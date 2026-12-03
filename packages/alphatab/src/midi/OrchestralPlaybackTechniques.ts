import type { Beat } from '@coderline/alphatab/model/Beat';
import type { Staff } from '@coderline/alphatab/model/Staff';

type Stroke = 'arco' | 'pizzicato' | 'spiccato';
type Contact = 'sul-ponticello' | 'sul-tasto';
type Mark = Stroke | Contact | 'ordinario';

const marks = new Map<string, Mark>([
    ['arco', 'arco'], ['pizz', 'pizzicato'], ['pizzicato', 'pizzicato'],
    ['spicc', 'spiccato'], ['spiccato', 'spiccato'], ['sul pont', 'sul-ponticello'],
    ['sul ponticello', 'sul-ponticello'], ['sul tasto', 'sul-tasto'], ['ord', 'ordinario'], ['ordinario', 'ordinario']
]);

/** @internal */
export function orchestralMarks(text: unknown): Mark[] {
    if (typeof text !== 'string') return [];
    return text.split(/[;\r\n]+/).flatMap(part => {
        const label = part.trim().toLowerCase().replace(/\.+$/, '').replace(/\s+/g, ' ');
        const mark = marks.get(label);
        return mark ? [mark] : [];
    });
}

/** Resolve score text in written staff order. Repeats re-use the state at their written destination. @internal */
export class OrchestralPlaybackTechniques {
    private readonly _staves = new Map<Staff, Map<Beat, readonly string[]>>();

    public get(beat: Beat): readonly string[] {
        const staff = beat.voice.bar.staff;
        if (staff.isPercussion) return [];
        let techniques = this._staves.get(staff);
        if (!techniques) {
            techniques = this._read(staff);
            this._staves.set(staff, techniques);
        }
        const written = beat.voice.beats[beat.index];
        return techniques.get(written) ?? [];
    }

    private _read(staff: Staff): Map<Beat, readonly string[]> {
        const result = new Map<Beat, readonly string[]>();
        let stroke: Stroke | undefined, contact: Contact | undefined;
        for (const bar of staff.bars) {
            const beats = bar.voices.flatMap(voice => voice.beats).sort((first, second) => first.playbackStart - second.playbackStart || first.voice.index - second.voice.index || first.index - second.index);
            let first = 0;
            while (first < beats.length) {
                let end = first + 1;
                while (end < beats.length && beats[end].playbackStart === beats[first].playbackStart) end++;
                for (let idx = first; idx < end; idx++) for (const mark of orchestralMarks(beats[idx].text)) {
                    if (mark === 'ordinario') { stroke = 'arco'; contact = undefined; }
                    else if (mark === 'sul-ponticello' || mark === 'sul-tasto') {
                        contact = mark;
                        if (!stroke || stroke === 'pizzicato') stroke = 'arco';
                    } else stroke = mark;
                }
                if (stroke) {
                    const active = contact && stroke !== 'pizzicato' ? [stroke, contact] : [stroke];
                    for (let idx = first; idx < end; idx++) result.set(beats[idx], active);
                }
                first = end;
            }
        }
        return result;
    }
}
