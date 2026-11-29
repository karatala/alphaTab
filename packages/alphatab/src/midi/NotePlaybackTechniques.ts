import type { Note } from '@coderline/alphatab/model/Note';
import { AccentuationType } from '@coderline/alphatab/model/AccentuationType';

/** Runtime sample-selection labels; standard MIDI bytes omit these labels. @internal */
export const notePlaybackTechniques = ['slap', 'pop', 'tap', 'palm-mute', 'harmonic', 'dead', 'ghost', 'staccato', 'accent', 'heavy-accent', 'tenuto', 'let-ring', 'vibrato', 'legato', 'tremolo'] as const;

/** @internal */
export function inferNotePlaybackTechniques(note: Note): string[] {
    const beat = note.beat;
    const flags = [beat.slap, beat.pop, beat.tap, note.isPalmMute, note.isHarmonic, note.isDead || beat.deadSlapped, note.isGhost, note.isStaccato,
        note.accentuated === AccentuationType.Normal, note.accentuated === AccentuationType.Heavy, note.accentuated === AccentuationType.Tenuto,
        note.isLetRing, note.vibrato !== 0 || beat.vibrato !== 0, note.isHammerPullOrigin || note.isHammerPullDestination || beat.isLegatoOrigin || beat.isLegatoDestination, beat.isTremolo];
    return notePlaybackTechniques.filter((_technique, idx) => flags[idx]);
}
