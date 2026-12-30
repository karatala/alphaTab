import { Logger } from '@coderline/alphatab/Logger';
import { AccentuationType } from '@coderline/alphatab/model/AccentuationType';
import type { Bar } from '@coderline/alphatab/model/Bar';
import type { Beat } from '@coderline/alphatab/model/Beat';
import { BrushType } from '@coderline/alphatab/model/BrushType';
import { Fingers } from '@coderline/alphatab/model/Fingers';
import { GolpeType } from '@coderline/alphatab/model/GolpeType';
import { GraceType } from '@coderline/alphatab/model/GraceType';
import { HarmonicType } from '@coderline/alphatab/model/HarmonicType';
import type { Note } from '@coderline/alphatab/model/Note';
import { NoteOrnament } from '@coderline/alphatab/model/NoteOrnament';
import { PickStroke } from '@coderline/alphatab/model/PickStroke';
import { SlideInType } from '@coderline/alphatab/model/SlideInType';
import { SlideOutType } from '@coderline/alphatab/model/SlideOutType';
import type { Staff } from '@coderline/alphatab/model/Staff';
import type { Track } from '@coderline/alphatab/model/Track';
import { VibratoType } from '@coderline/alphatab/model/VibratoType';

/**
 * MusicXML writes standard notation and tablature of one instrument as two staves with the same music.
 * alphaTab shows both from one staff. This class moves the strings, frets and techniques of the tablature
 * staff to the notes of the notation staff above it and removes the tablature staff.
 * Staves with different music stay separate, so no note is lost.
 * @internal
 */
export class MusicXmlTablatureMerger {
    // tablature note -> the same note on the notation staff
    private _links: Map<Note, Note> = new Map<Note, Note>();

    public static merge(track: Track): void {
        for (let i = track.staves.length - 1; i > 0; i--) {
            const notation = track.staves[i - 1];
            const tablature = track.staves[i];
            if (
                tablature.isPercussion ||
                notation.isPercussion ||
                tablature.showStandardNotation ||
                tablature.tuning.length === 0 ||
                notation.tuning.length > 0
            ) {
                continue;
            }

            const merger = new MusicXmlTablatureMerger();
            if (merger._linkStaves(notation, tablature)) {
                merger._moveTablature(notation, tablature);
                track.staves.splice(i, 1);
                for (let j = i; j < track.staves.length; j++) {
                    track.staves[j].index = j;
                }
            } else {
                Logger.warning(
                    'MusicXML',
                    `Tablature staff ${i + 1} of '${track.name}' has other notes than staff ${i}, both staves are kept`
                );
            }
        }
    }

    private static _getPitch(note: Note): number {
        return note.octave * 12 + note.tone;
    }

    private static _collectNotes(bar: Bar | undefined): Map<string, Note[]> {
        const notes = new Map<string, Note[]>();
        if (!bar) {
            return notes;
        }
        for (const voice of bar.voices) {
            let graceIndex = 0;
            for (const beat of voice.beats) {
                let position = Math.round(beat.displayStart).toString();
                if (beat.graceType === GraceType.None) {
                    graceIndex = 0;
                } else {
                    position += `_${graceIndex}`;
                    graceIndex++;
                }
                if (!notes.has(position)) {
                    notes.set(position, []);
                }
                for (const note of beat.notes) {
                    notes.get(position)!.push(note);
                }
            }
        }
        return notes;
    }

    private _linkStaves(notation: Staff, tablature: Staff): boolean {
        for (let i = 0; i < Math.max(notation.bars.length, tablature.bars.length); i++) {
            const notationNotes = MusicXmlTablatureMerger._collectNotes(notation.bars[i]);
            const tablatureNotes = MusicXmlTablatureMerger._collectNotes(tablature.bars[i]);
            for (const [position, notes] of tablatureNotes) {
                if (!this._linkNotes(notationNotes.get(position) ?? [], notes)) {
                    return false;
                }
                notationNotes.delete(position);
            }
            // tablature often omits tied notes
            for (const notes of notationNotes.values()) {
                if (notes.some(n => !n.isTieDestination)) {
                    return false;
                }
            }
        }
        return true;
    }

    private _linkNotes(notation: Note[], tablature: Note[]): boolean {
        const openNotation = notation.slice();
        const openTablature: Note[] = [];
        for (const note of tablature) {
            const index = openNotation.findIndex(
                n => MusicXmlTablatureMerger._getPitch(n) === MusicXmlTablatureMerger._getPitch(note)
            );
            if (index < 0) {
                openTablature.push(note);
            } else if (!MusicXmlTablatureMerger._hasMatchingFret(note)) {
                return false;
            } else {
                this._links.set(note, openNotation[index]);
                openNotation.splice(index, 1);
            }
        }

        // a harmonic or dead note can show the fretted pitch on one staff and the sounding pitch on the other
        if (openTablature.length > 0) {
            if (
                openTablature.length !== openNotation.length ||
                openTablature.some(
                    (n, i) =>
                        n.harmonicType === HarmonicType.None &&
                        openNotation[i].harmonicType === HarmonicType.None &&
                        !n.isDead
                )
            ) {
                return false;
            }
            for (let i = 0; i < openTablature.length; i++) {
                this._links.set(openTablature[i], openNotation[i]);
            }
            return true;
        }
        return openNotation.every(n => n.isTieDestination);
    }

    private static _hasMatchingFret(note: Note): boolean {
        return (
            !note.isStringed ||
            note.isDead ||
            note.harmonicType !== HarmonicType.None ||
            note.stringTuning + note.fret === MusicXmlTablatureMerger._getPitch(note)
        );
    }

    private _moveTablature(notation: Staff, tablature: Staff): void {
        notation.stringTuning = tablature.stringTuning;
        notation.capo = tablature.capo;
        notation.showTablature = true;
        notation.showStandardNotation = true;

        const beats = new Set<Beat>();
        for (const [from, to] of this._links) {
            this._moveNote(from, to);
            if (!beats.has(from.beat)) {
                beats.add(from.beat);
                MusicXmlTablatureMerger._moveBeat(from.beat, to.beat);
            }
        }

        // omitted tied notes stay on the string of their origin
        for (const bar of notation.bars) {
            for (const voice of bar.voices) {
                for (const beat of voice.beats) {
                    for (const note of beat.notes) {
                        if (!note.isStringed && note.tieOrigin !== null && note.tieOrigin.isStringed) {
                            MusicXmlTablatureMerger._setString(note, note.tieOrigin);
                        }
                    }
                }
            }
        }
    }

    private static _setString(note: Note, source: Note): void {
        note.string = source.string;
        note.fret = source.fret;
        note.beat.noteStringLookup.set(note.string, note);
    }

    private _moveNote(from: Note, to: Note): void {
        if (from.isStringed) {
            MusicXmlTablatureMerger._setString(to, from);
        }

        if (from.hasBend && !to.hasBend) {
            for (const point of from.bendPoints!) {
                to.addBendPoint(point);
            }
        }
        if (from.harmonicType !== HarmonicType.None) {
            to.harmonicType = from.harmonicType;
            to.harmonicValue = from.harmonicValue;
        }
        if (from.isDead) {
            to.isDead = true;
            if (to.style) {
                to.style.noteHead = undefined;
            }
        }
        // tablature can also put a tied fret in parentheses
        if (from.isGhost && !to.isTieDestination) {
            to.isGhost = true;
        }
        to.isHammerPullOrigin = to.isHammerPullOrigin || from.isHammerPullOrigin;
        to.isLeftHandTapped = to.isLeftHandTapped || from.isLeftHandTapped;
        to.isPalmMute = to.isPalmMute || from.isPalmMute;
        to.isLetRing = to.isLetRing || from.isLetRing;
        to.isStaccato = to.isStaccato || from.isStaccato;
        if (to.accentuated === AccentuationType.None) {
            to.accentuated = from.accentuated;
        }
        if (to.vibrato === VibratoType.None) {
            to.vibrato = from.vibrato;
        }
        if (to.ornament === NoteOrnament.None) {
            to.ornament = from.ornament;
        }
        if (to.trillValue < 0) {
            to.trillValue = from.trillValue;
        }
        if (to.leftHandFinger === Fingers.Unknown) {
            to.leftHandFinger = from.leftHandFinger;
        }
        if (to.rightHandFinger === Fingers.Unknown) {
            to.rightHandFinger = from.rightHandFinger;
        }
        if (to.slideInType === SlideInType.None) {
            to.slideInType = from.slideInType;
        }
        if (to.slideOutType === SlideOutType.None && from.slideOutType !== SlideOutType.None) {
            to.slideOutType = from.slideOutType;
            if (from.slideTarget !== null && this._links.has(from.slideTarget)) {
                to.slideTarget = this._links.get(from.slideTarget)!;
                to.slideTarget.slideOrigin = to;
            }
        }
        if (to.slurDestination === null && from.slurDestination !== null && this._links.has(from.slurDestination)) {
            const destination = this._links.get(from.slurDestination)!;
            if (destination.slurOrigin === null) {
                to.slurDestination = destination;
                destination.slurOrigin = to;
                destination.isSlurDestination = true;
            }
        }
    }

    private static _moveBeat(from: Beat, to: Beat): void {
        if (to.pickStroke === PickStroke.None) {
            to.pickStroke = from.pickStroke;
        }
        if (to.brushType === BrushType.None) {
            to.brushType = from.brushType;
            to.brushDuration = from.brushDuration;
        }
        if (to.golpe === GolpeType.None) {
            to.golpe = from.golpe;
        }
        to.tap = to.tap || from.tap;
        if (!to.hasWhammyBar && from.hasWhammyBar) {
            for (const point of from.whammyBarPoints!) {
                to.addWhammyBarPoint(point);
            }
        }
        if (to.tremoloPicking === undefined) {
            to.tremoloPicking = from.tremoloPicking;
        }
        if (to.fermata === null) {
            to.fermata = from.fermata;
        }
        if (to.text === null) {
            to.text = from.text;
        }
        if (to.lyrics === null) {
            to.lyrics = from.lyrics;
        }
        if (to.chordId === null && from.chordId !== null) {
            const chord = from.voice.bar.staff.getChord(from.chordId);
            if (chord !== null) {
                to.voice.bar.staff.addChord(from.chordId, chord);
                to.chordId = from.chordId;
            }
        }
    }
}
