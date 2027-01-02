import { Environment } from '@coderline/alphatab/Environment';
import { Logger } from '@coderline/alphatab/Logger';
import type { Settings } from '@coderline/alphatab/Settings';
import { AlphaSynthWebAudioOutputBase } from '@coderline/alphatab/platform/javascript/AlphaSynthWebAudioOutputBase';
import { BrowserUiFacade } from '@coderline/alphatab/platform/javascript/BrowserUiFacade';
import type {
    IAlphaSynthWorker,
    IAlphaSynthWorkerMessage,
    IAlphaTabWorker
} from '@coderline/alphatab/platform/worker/AlphaTabWorkerProtocol';
import { SynthConstants } from '@coderline/alphatab/synth/SynthConstants';
import { CircularSampleBuffer } from '@coderline/alphatab/synth/ds/CircularSampleBuffer';

/**
 * @target web
 * @internal
 */
type AudioWorkletProcessorMessagePort<T> = Omit<IAlphaTabWorker<T>, 'terminate'> & Pick<MessagePort, 'start'>;

/**
 * @target web
 * @internal
 */
interface AudioWorkletProcessor {
    readonly port: AudioWorkletProcessorMessagePort<IAlphaSynthWorkerMessage>;
    process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}

/**
 * @target web
 * @internal
 */
declare let AudioWorkletProcessor: {
    prototype: AudioWorkletProcessor;
    new (options?: AudioWorkletNodeOptions): AudioWorkletProcessor;
};

/**
 * @target web
 * @internal
 */
interface AudioWorkletNode<T> extends AudioNode {
    readonly port: AudioWorkletProcessorMessagePort<T>;
}

// Bug 646: Safari 14.1 is buggy regarding audio worklets
// globalThis cannot be used to access registerProcessor or samplerate
// we need to really use them as globals
/**
 * @target web
 * @internal
 */
declare let registerProcessor: any;
/**
 * @target web
 * @internal
 */
declare let sampleRate: number;

/**
 * This class implements a HTML5 Web Audio API based audio output device
 * for alphaSynth using the modern Audio Worklets.
 * @target web
 * @internal
 */
export class AlphaSynthWebWorklet {
    private static _isRegistered = false;
    public static init() {
        if (AlphaSynthWebWorklet._isRegistered) {
            return;
        }
        AlphaSynthWebWorklet._isRegistered = true;
        registerProcessor(
            'alphatab',
            class AlphaSynthWebWorkletProcessor extends AudioWorkletProcessor {
                public static readonly BufferSize: number = 4096;
                private readonly _packetSamples: number;

                private _outputBuffer: Float32Array = new Float32Array(0);
                private _circularBuffer!: CircularSampleBuffer;
                private _bufferCount: number = 0;
                private readonly _reserveBufferCount: number;
                private _useReserve = false;
                private _isDrained = false;
                private _requestedBufferCount: number = 0;
                private _unreportedFrames = 0;
                private _isStopped = false;
                private _streamPort: MessagePort | null = null;

                constructor(options: AudioWorkletNodeOptions) {
                    super(options);

                    Logger.debug('WebAudio', 'creating processor');
                    const frames = options.processorOptions.sampleBufferSize ?? AlphaSynthWebWorkletProcessor.BufferSize;
                    this._packetSamples = frames * SynthConstants.AudioChannels;

                    this._bufferCount = Math.max(2 * Math.ceil(128 / frames), Math.floor(
                        (options.processorOptions.bufferTimeInMilliseconds * sampleRate) /
                            1000 /
                            frames
                    ));
                    this._reserveBufferCount = Math.ceil(((options.processorOptions.reserveInMilliseconds ?? 0) * sampleRate) / 1000 / frames);
                    this._circularBuffer = new CircularSampleBuffer(
                        this._packetSamples * Math.max(this._bufferCount, this._reserveBufferCount)
                    );

                    this.port.addEventListener('message', e => this._handleMessage(e));
                    this.port.start();
                }

                private _handleMessage(e: MessageEvent<IAlphaSynthWorkerMessage>) {
                    const data = e.data;
                    const cmd = data.cmd;
                    switch (cmd) {
                        case 'alphaSynth.output.connect':
                            this._streamPort?.close();
                            this._streamPort = data.port;
                            this._streamPort.onmessage = event => this._handleMessage(event);
                            this._streamPort.start();
                            break;
                        case 'alphaSynth.output.addSamples':
                            const f: Float32Array = data.samples;
                            this._circularBuffer.write(f, 0, f.length);
                            this._requestedBufferCount--;
                            // The player has no more audio: do not repeat the many requests of the reserve.
                            this._isDrained = f.length === 0;
                            break;
                        case 'alphaSynth.output.resetSamples':
                            this._circularBuffer.clear();
                            this._unreportedFrames = 0;
                            break;
                        case 'alphaSynth.output.reserve':
                            this._useReserve = data.enabled;
                            break;
                        case 'alphaSynth.output.stop':
                            this._isStopped = true;
                            this._streamPort?.close();
                            this._streamPort = null;
                            break;
                    }
                }

                public override process(
                    _inputs: Float32Array[][],
                    outputs: Float32Array[][],
                    _parameters: Record<string, Float32Array>
                ): boolean {
                    if (outputs.length !== 1 && outputs[0].length !== 2) {
                        return false;
                    }

                    const left: Float32Array = outputs[0][0];
                    const right: Float32Array = outputs[0][1];

                    if (!left || !right) {
                        return true;
                    }

                    const samples: number = left.length + right.length;
                    let buffer = this._outputBuffer;
                    if (buffer.length !== samples) {
                        buffer = new Float32Array(samples);
                        this._outputBuffer = buffer;
                    }
                    const samplesFromBuffer = this._circularBuffer.read(
                        buffer,
                        0,
                        Math.min(buffer.length, this._circularBuffer.count)
                    );
                    const framesFromBuffer = samplesFromBuffer / SynthConstants.AudioChannels;
                    let s: number = 0;
                    const min = Math.min(left.length, framesFromBuffer);
                    for (let i: number = 0; i < min; i++) {
                        left[i] = buffer[s++];
                        right[i] = buffer[s++];
                    }

                    if (framesFromBuffer < left.length) {
                        for (let i = framesFromBuffer; i < left.length; i++) {
                            left[i] = 0;
                            right[i] = 0;
                        }
                    }

                    // Report about 100 times per second, not for each quantum: each report updates the position in the worker
                    // and on the main thread. An incomplete quantum reports at once, so the end of playback is not delayed.
                    this._unreportedFrames += framesFromBuffer;
                    if (this._unreportedFrames >= 512 || (this._unreportedFrames > 0 && framesFromBuffer < left.length)) {
                        (this._streamPort ?? this.port).postMessage({
                            cmd: 'alphaSynth.output.samplesPlayed',
                            samples: this._unreportedFrames
                        });
                        this._unreportedFrames = 0;
                    }
                    this._requestBuffers();

                    return this._circularBuffer.count > 0 || !this._isStopped;
                }

                private _requestBuffers(): void {
                    if (this._useReserve && !this._isDrained && this._reserveBufferCount > this._bufferCount) {
                        // Keep the reserve full: a stop in message delivery can come at any time.
                        const reserveSamples = this._reserveBufferCount * this._packetSamples;
                        while (this._circularBuffer.count + (this._requestedBufferCount + 1) * this._packetSamples <= reserveSamples) {
                            (this._streamPort ?? this.port).postMessage({ cmd: 'alphaSynth.output.sampleRequest' });
                            this._requestedBufferCount++;
                        }
                        return;
                    }
                    // if we fall under the half of buffers
                    // we request one half
                    const halfBufferCount = Math.max(1, (this._bufferCount / 2) | 0);
                    const halfSamples: number = halfBufferCount * this._packetSamples;
                    // Issue #631: it can happen that requestBuffers is called multiple times
                    // before we already get samples via addSamples, therefore we need to
                    // remember how many buffers have been requested, and consider them as available.
                    const bufferedSamples =
                        this._circularBuffer.count +
                        this._requestedBufferCount * this._packetSamples;
                    if (bufferedSamples < halfSamples) {
                        for (let i: number = 0; i < halfBufferCount; i++) {
                            (this._streamPort ?? this.port).postMessage({
                                cmd: 'alphaSynth.output.sampleRequest'
                            });
                        }
                        this._requestedBufferCount += halfBufferCount;
                    }
                }
            }
        );
    }
}

/**
 * This class implements a HTML5 Web Audio API based audio output device
 * for alphaSynth. It can be controlled via a JS API.
 * @target web
 * @internal
 */
export class AlphaSynthAudioWorkletOutput extends AlphaSynthWebAudioOutputBase {
    private _worklet: AudioWorkletNode<IAlphaSynthWorkerMessage> | null = null;
    private _bufferTimeInMilliseconds: number = 0;
    /**
     * The queue while the player allows a reserve. WebKit sends worker messages through the page main thread,
     * so a busy page delays them. 0 keeps the usual queue.
     */
    public reserveInMilliseconds: number = 0;
    private _synthWorker: IAlphaSynthWorker | null = null;
    private readonly _settings: Settings;
    private _boundHandleMessage: (e: MessageEvent<IAlphaSynthWorkerMessage>) => void;

    public constructor(settings: Settings, options?: AudioContextOptions, sampleBufferSize = 4096) {
        super(options, sampleBufferSize);
        this._settings = settings;
        this._boundHandleMessage = e => this._handleMessage(e);
    }

    public connectWorker(worker: IAlphaSynthWorker): void {
        this._synthWorker = worker;
    }

    public override open(bufferTimeInMilliseconds: number) {
        super.open(bufferTimeInMilliseconds);
        this._bufferTimeInMilliseconds = bufferTimeInMilliseconds > 0 ? bufferTimeInMilliseconds : this.sampleBufferSize * 2000 / this.sampleRate;
        const context = this.context!;
        BrowserUiFacade.createAlphaSynthAudioWorklet(context, this._settings).then(
            () => {
                if (this.context === context) {
                    this.onReady();
                }
            },
            (reason: unknown) => {
                Logger.error('WebAudio', `Audio Worklet creation failed: reason=${reason}`);
            }
        );
    }

    public override play(streamId = 0): void {
        super.play();
        const ctx = this.context!;

        this._worklet = new AudioWorkletNode(ctx, 'alphatab', {
            numberOfOutputs: 1,
            outputChannelCount: [2],
            processorOptions: {
                // Some devices take one large block at a time (80 ms on a Galaxy Tab S3). All its quanta render before new
                // samples can arrive, and a refill starts below half of the queue. Four blocks keep one block and a reserve in that half.
                bufferTimeInMilliseconds: Math.max(this._bufferTimeInMilliseconds, (ctx.baseLatency || 0) * 4000),
                sampleBufferSize: this.sampleBufferSize,
                reserveInMilliseconds: this.reserveInMilliseconds
            }
        }) as AudioWorkletNode<IAlphaSynthWorkerMessage>;

        if (this._synthWorker) {
            const channel = new MessageChannel();
            this._worklet.port.postMessage({ cmd: 'alphaSynth.output.connect', port: channel.port1, streamId }, [channel.port1]);
            this._synthWorker.postMessage({ cmd: 'alphaSynth.output.connect', port: channel.port2, streamId }, [channel.port2]);
        }

        this._worklet.port.addEventListener('message', this._boundHandleMessage);
        this._worklet.port.start();
        this.source!.connect(this._worklet);
        this.source!.start(0);
        this._worklet.connect(ctx.destination);
    }

    private _handleMessage(e: MessageEvent<IAlphaSynthWorkerMessage>) {
        const data = e.data;
        const cmd = data.cmd;
        switch (cmd) {
            case 'alphaSynth.output.samplesPlayed':
                this.onSamplesPlayed(data.samples);
                break;
            case 'alphaSynth.output.sampleRequest':
                this.onSampleRequest();
                break;
        }
    }

    public override pause(): void {
        super.pause();
        if (this._worklet) {
            this._worklet.port.postMessage({
                cmd: 'alphaSynth.output.stop'
            });
            this._worklet.port.removeEventListener('message', this._boundHandleMessage);
            this._worklet.disconnect();
        }
        this._worklet = null;
    }

    private _postWorkerMessage(message: IAlphaSynthWorkerMessage) {
        const worklet = this._worklet;
        if (worklet) {
            worklet.port.postMessage(message);
        }
    }

    public addSamples(f: Float32Array): void {
        this._postWorkerMessage({
            cmd: 'alphaSynth.output.addSamples',
            samples: Environment.prepareForPostMessage(f)
        });
    }

    public resetSamples(): void {
        this._postWorkerMessage({
            cmd: 'alphaSynth.output.resetSamples'
        });
    }
}
