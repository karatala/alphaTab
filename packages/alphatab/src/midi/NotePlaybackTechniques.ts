import type { Note } from '@coderline/alphatab/model/Note';
import { AccentuationType } from '@coderline/alphatab/model/AccentuationType';
import { PercussionMapper } from '@coderline/alphatab/model/PercussionMapper';

/** Runtime sample-selection labels; standard MIDI bytes omit these labels. @internal */
export const notePlaybackTechniques = ['slap', 'pop', 'tap', 'palm-mute', 'harmonic', 'dead', 'ghost', 'staccato', 'accent', 'heavy-accent', 'tenuto', 'let-ring', 'vibrato', 'legato', 'tremolo',
    'hammer-on', 'pull-off', 'slide', 'hihat-closed', 'hihat-half-open', 'hihat-open', 'hihat-pedal',
    'arco', 'pizzicato', 'spiccato', 'sul-ponticello', 'sul-tasto', 'wah-open', 'wah-closed'] as const;

/** @internal */
export function inferNotePlaybackTechniques(note: Note, orchestral: readonly string[] = []): string[] {
    const beat = note.beat;
    const percussion = beat.voice.bar.staff.isPercussion && note.isPercussion ? PercussionMapper.getArticulation(note) : null;
    const hat = percussion?.uniqueId === 'Charley.92' ? 92 : percussion?.outputMidiNumber;
    const hammerPull = !percussion ? note.hammerPullOrigin : null;
    const interval = hammerPull ? note.realValueWithoutHarmonic - hammerPull.realValueWithoutHarmonic : 0;
    const flags = [beat.slap, beat.pop, beat.tap, note.isPalmMute, note.isHarmonic, note.isDead || beat.deadSlapped, note.isGhost, note.isStaccato,
        note.accentuated === AccentuationType.Normal, note.accentuated === AccentuationType.Heavy, note.accentuated === AccentuationType.Tenuto,
        note.isLetRing, note.vibrato !== 0 || beat.vibrato !== 0, note.isHammerPullOrigin || note.isHammerPullDestination || beat.isLegatoOrigin || beat.isLegatoDestination || !!note.slurOrigin, beat.isTremolo,
        interval > 0, interval < 0, !!note.slideTarget || !!note.slideOrigin, hat === 42, hat === 92, hat === 46, hat === 44];
    return notePlaybackTechniques.filter((technique, idx) => flags[idx] || orchestral.includes(technique));
}
