/**
 * Deterministic TypeScript `wfdj-theory-check` implementation
 * matching WFDJ-PRD.md §8.3 (shared parity with Python `pod/` implementation).
 */

export type CamelotLetter = 'A' | 'B';

export interface ParsedCamelot {
  num: number; // 1..12
  letter: CamelotLetter;
  code: string; // e.g. '8A'
}

export type ScaleName =
  | 'natural_minor'
  | 'phrygian'
  | 'harmonic_minor'
  | 'dorian'
  | 'minor_pentatonic'
  | 'major';

export type PitchRole =
  | 'borrowed'
  | 'borrowed_vocal'
  | 'owned'
  | 'owned_audio'
  | 'drum';

export interface TheoryErrorDetail {
  ok: false;
  error: 'rule_violation';
  rule: string;
  detail: Record<string, unknown>;
  hint: string;
}

/**
 * Camelot code -> tonic pitch class (C=0, C#=1, D=2, ..., B=11).
 */
const CAMELOT_TO_PITCH_CLASS: Readonly<Record<string, number>> = {
  // Minor keys (A)
  '1A': 8, // Ab / G# minor
  '2A': 3, // Eb / D# minor
  '3A': 10, // Bb / A# minor
  '4A': 5, // F minor
  '5A': 0, // C minor
  '6A': 7, // G minor
  '7A': 2, // D minor
  '8A': 9, // A minor
  '9A': 4, // E minor
  '10A': 11, // B minor
  '11A': 6, // F# / Gb minor
  '12A': 1, // Db / C# minor
  // Major keys (B)
  '1B': 11, // B major
  '2B': 6, // F# / Gb major
  '3B': 1, // Db / C# major
  '4B': 8, // Ab / G# major
  '5B': 3, // Eb / D# major
  '6B': 10, // Bb / A# major
  '7B': 5, // F major
  '8B': 0, // C major
  '9B': 7, // G major
  '10B': 2, // D major
  '11B': 9, // A major
  '12B': 4, // E major
};

export const SCALE_INTERVALS: Readonly<Record<ScaleName, readonly number[]>> = {
  natural_minor: [0, 2, 3, 5, 7, 8, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor_pentatonic: [0, 3, 5, 7, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};

export interface TempoRatioSpec {
  readonly label: '1:1' | '2:1' | '1:2' | '3:2' | '2:3' | '4:3' | '3:4';
  readonly value: number;
  readonly needsChop: boolean;
}

export const TEMPO_RATIOS: readonly TempoRatioSpec[] = [
  { label: '1:1', value: 1, needsChop: false },
  { label: '2:1', value: 2, needsChop: false },
  { label: '1:2', value: 0.5, needsChop: false },
  { label: '3:2', value: 1.5, needsChop: true },
  { label: '2:3', value: 2 / 3, needsChop: true },
  { label: '4:3', value: 4 / 3, needsChop: true },
  { label: '3:4', value: 0.75, needsChop: true },
];

export const DEFAULT_SOFT_MAX_STRETCH_PCT = 12;
export const HARD_STRETCH_CEILING_PCT = 15;
export const DEFAULT_SOFT_PITCH_SHIFT_ST = 2;
export const HARD_PITCH_SHIFT_CEILING_ST = 3;
export const OWNED_MAX_PITCH_SHIFT_ST = 1;
export const SUB_BASS_MIN_MIDI = 25; // C#1 (~34.6 Hz; D1 = 26 = 36.7 Hz)
export const LOW_REGISTER_OCTAVE_THRESHOLD_MIDI = 40; // E2 (82.4 Hz)

export function parseCamelot(code: string): ParsedCamelot {
  const m = /^\s*(1[0-2]|[1-9])([ABab])\s*$/.exec(code);
  if (!m) {
    throw new Error(`Invalid Camelot code: '${code}'`);
  }
  const num = Number(m[1]);
  const letter = m[2]!.toUpperCase() as CamelotLetter;
  return { num, letter, code: `${num}${letter}` };
}

export function formatCamelot(num: number, letter: CamelotLetter): string {
  const norm = (((num - 1) % 12) + 12) % 12 + 1;
  return `${norm}${letter}`;
}

export function camelotToRootPitchClass(code: string): number {
  const parsed = parseCamelot(code);
  const pc = CAMELOT_TO_PITCH_CLASS[parsed.code];
  if (pc === undefined) {
    throw new Error(`Unknown Camelot code: '${code}'`);
  }
  return pc;
}

/**
 * Transposes a Camelot code by `semitones` (+1 st = +7 on Camelot wheel mod 12).
 */
export function transposeCamelot(code: string, semitones: number): string {
  if (!Number.isInteger(semitones)) {
    throw new Error(`semitones must be an integer, got ${semitones}`);
  }
  const { num, letter } = parseCamelot(code);
  const shiftedNum = (((num - 1 + 7 * semitones) % 12) + 12) % 12 + 1;
  return `${shiftedNum}${letter}`;
}

/**
 * `hard.camelot_compat`:
 * Two pitched elements sounding together must be:
 * - same code, OR
 * - N±1 with the same letter, OR
 * - same N with different letter.
 */
export function checkCamelotCompat(codeA: string, codeB: string): boolean {
  const a = parseCamelot(codeA);
  const b = parseCamelot(codeB);
  if (a.num === b.num) return true; // same code OR relative major/minor
  if (a.letter !== b.letter) return false;
  const diff = (a.num - b.num + 12) % 12;
  return diff === 1 || diff === 11;
}

export interface PitchShiftOptions {
  role?: PitchRole;
  softMaxSemitones?: number;
  hardMaxSemitones?: number;
  requestedShiftSemitones?: number;
}

export interface PitchShiftResult {
  ok: boolean;
  compatible: boolean;
  sourceCamelot: string;
  targetCamelot: string;
  shiftSemitones: number | null;
  shiftedCamelot: string | null;
  softWarning: boolean;
  softWarnings: string[];
  hardViolation: boolean;
  rule?: 'hard.camelot_compat' | 'soft.pitch_shift_semitones' | 'hard.pitch_shift_ceiling';
  hint?: string;
}

function normalizePitchRole(role: PitchRole | undefined): 'borrowed' | 'owned' | 'drum' {
  if (role === 'drum') return 'drum';
  if (role === 'owned' || role === 'owned_audio') return 'owned';
  return 'borrowed';
}

function resolvePitchLimits(options: PitchShiftOptions): {
  softMax: number;
  hardMax: number;
} {
  const role = normalizePitchRole(options.role);
  if (role === 'drum') {
    return { softMax: 0, hardMax: 0 };
  }
  if (role === 'owned') {
    const hardMax = Math.min(options.hardMaxSemitones ?? OWNED_MAX_PITCH_SHIFT_ST, OWNED_MAX_PITCH_SHIFT_ST);
    const softMax = Math.min(options.softMaxSemitones ?? hardMax, hardMax);
    return { softMax, hardMax };
  }
  const hardMax = Math.min(
    options.hardMaxSemitones ?? HARD_PITCH_SHIFT_CEILING_ST,
    HARD_PITCH_SHIFT_CEILING_ST,
  );
  const softMax = Math.min(options.softMaxSemitones ?? DEFAULT_SOFT_PITCH_SHIFT_ST, hardMax);
  return { softMax, hardMax };
}

/**
 * Evaluates `hard.camelot_compat`, `soft.pitch_shift_semitones`, and
 * `hard.pitch_shift_ceiling` (§8.3).
 *
 * If `requestedShiftSemitones` is provided, validates that exact shift.
 * Otherwise finds the minimum-magnitude shift within `[-hardMax, +hardMax]`
 * that yields Camelot compatibility.
 */
export function checkPitchShift(
  sourceCamelot: string,
  targetCamelot: string,
  options: PitchShiftOptions = {},
): PitchShiftResult {
  const src = parseCamelot(sourceCamelot).code;
  const dst = parseCamelot(targetCamelot).code;
  const role = normalizePitchRole(options.role);
  const { softMax, hardMax } = resolvePitchLimits(options);

  if (options.requestedShiftSemitones !== undefined) {
    const shift = options.requestedShiftSemitones;
    if (role === 'drum' && shift !== 0) {
      return {
        ok: false,
        compatible: false,
        sourceCamelot: src,
        targetCamelot: dst,
        shiftSemitones: shift,
        shiftedCamelot: null,
        softWarning: false,
        softWarnings: [],
        hardViolation: true,
        rule: 'soft.pitch_shift_semitones',
        hint: 'Drums must never be pitch-shifted.',
      };
    }
    if (role === 'owned' && Math.abs(shift) > OWNED_MAX_PITCH_SHIFT_ST) {
      return {
        ok: false,
        compatible: false,
        sourceCamelot: src,
        targetCamelot: dst,
        shiftSemitones: shift,
        shiftedCamelot: transposeCamelot(src, shift),
        softWarning: false,
        softWarnings: [],
        hardViolation: true,
        rule: 'soft.pitch_shift_semitones',
        hint: `Owned audio shift ${shift} st exceeds ±${OWNED_MAX_PITCH_SHIFT_ST} st limit; re-render from MIDI in target key.`,
      };
    }
    if (Math.abs(shift) > hardMax) {
      return {
        ok: false,
        compatible: false,
        sourceCamelot: src,
        targetCamelot: dst,
        shiftSemitones: shift,
        shiftedCamelot: transposeCamelot(src, shift),
        softWarning: false,
        softWarnings: [],
        hardViolation: true,
        rule: 'hard.pitch_shift_ceiling',
        hint: `Pitch shift ${shift} st exceeds hard ceiling ±${hardMax} st for role '${role}'.`,
      };
    }
    const shifted = transposeCamelot(src, shift);
    const compat = checkCamelotCompat(shifted, dst);
    if (!compat) {
      return {
        ok: false,
        compatible: false,
        sourceCamelot: src,
        targetCamelot: dst,
        shiftSemitones: shift,
        shiftedCamelot: shifted,
        softWarning: false,
        softWarnings: [],
        hardViolation: true,
        rule: 'hard.camelot_compat',
        hint: `Shifted key ${shifted} (from ${src} by ${shift} st) is incompatible with target ${dst}.`,
      };
    }
    const softWarn = Math.abs(shift) > softMax;
    return {
      ok: true,
      compatible: true,
      sourceCamelot: src,
      targetCamelot: dst,
      shiftSemitones: shift,
      shiftedCamelot: shifted,
      softWarning: softWarn,
      softWarnings: softWarn ? ['soft.pitch_shift_semitones'] : [],
      hardViolation: false,
      ...(softWarn
        ? {
            rule: 'soft.pitch_shift_semitones' as const,
            hint: `Pitch shift ${shift} st exceeds soft target ±${softMax} st (within hard ceiling ±${hardMax} st).`,
          }
        : {}),
    };
  }

  // Search minimum magnitude shift in [0, 1, -1, 2, -2, ...]
  const candidates: number[] = [0];
  for (let mag = 1; mag <= hardMax; mag++) {
    candidates.push(mag, -mag);
  }
  for (const shift of candidates) {
    const shifted = transposeCamelot(src, shift);
    if (checkCamelotCompat(shifted, dst)) {
      const softWarn = Math.abs(shift) > softMax;
      return {
        ok: true,
        compatible: true,
        sourceCamelot: src,
        targetCamelot: dst,
        shiftSemitones: shift,
        shiftedCamelot: shifted,
        softWarning: softWarn,
        softWarnings: softWarn ? ['soft.pitch_shift_semitones'] : [],
        hardViolation: false,
        ...(softWarn
          ? {
              rule: 'soft.pitch_shift_semitones' as const,
              hint: `Requires ${shift} st shift (exceeds soft limit ±${softMax} st, within hard ceiling ±${hardMax} st).`,
            }
          : {}),
      };
    }
  }

  return {
    ok: false,
    compatible: false,
    sourceCamelot: src,
    targetCamelot: dst,
    shiftSemitones: null,
    shiftedCamelot: null,
    softWarning: false,
    softWarnings: [],
    hardViolation: true,
    rule: 'hard.camelot_compat',
    hint: `Key ${src} cannot reach Camelot compatibility with ${dst} within ±${hardMax} semitones.`,
  };
}

/**
 * Returns all unique Camelot codes that can reach compatibility with `camelot`
 * using an integer pitch shift of at most `maxShiftSt` semitones (sorted by number then letter).
 */
export function resolveCompatibleCamelots(camelot: string, maxShiftSt = 2): string[] {
  const target = parseCamelot(camelot);
  if (!Number.isInteger(maxShiftSt) || maxShiftSt < 0 || maxShiftSt > HARD_PITCH_SHIFT_CEILING_ST) {
    throw new Error(
      `maxShiftSt must be an integer in [0, ${HARD_PITCH_SHIFT_CEILING_ST}], got ${maxShiftSt}`,
    );
  }

  const results = new Set<string>();
  const letters: CamelotLetter[] = ['A', 'B'];
  for (let num = 1; num <= 12; num++) {
    for (const letter of letters) {
      const candidate = `${num}${letter}`;
      for (let shift = -maxShiftSt; shift <= maxShiftSt; shift++) {
        if (checkCamelotCompat(transposeCamelot(candidate, shift), target.code)) {
          results.add(candidate);
          break;
        }
      }
    }
  }

  return [...results].sort((a, b) => {
    const pa = parseCamelot(a);
    const pb = parseCamelot(b);
    if (pa.num !== pb.num) return pa.num - pb.num;
    return pa.letter.localeCompare(pb.letter);
  });
}

export interface EnergyLiftResult {
  ok: boolean;
  modulated: boolean;
  beforeCamelot: string;
  afterCamelot: string;
  liftSemitones: number | null;
  rule?: 'soft.energy_lift';
  hint?: string;
}

export interface EnergyLiftOptions {
  allowedSemitones?: readonly number[];
  atDropBoundary?: boolean;
}

/**
 * `soft.energy_lift` (§8.3):
 * At a drop boundary only, the whole arrangement may modulate up by +1 or +2 semitones
 * (Camelot +7 or +2 on the number, same letter). Zero modulation is also valid.
 */
export function checkEnergyLift(
  beforeCamelot: string,
  afterCamelot: string,
  options: EnergyLiftOptions | readonly number[] = {},
): EnergyLiftResult {
  const allowedSemitones = Array.isArray(options)
    ? options
    : ((options as EnergyLiftOptions).allowedSemitones ?? [1, 2]);
  const atDropBoundary = Array.isArray(options)
    ? true
    : ((options as EnergyLiftOptions).atDropBoundary ?? true);

  const before = parseCamelot(beforeCamelot).code;
  const after = parseCamelot(afterCamelot).code;

  if (before === after) {
    return {
      ok: true,
      modulated: false,
      beforeCamelot: before,
      afterCamelot: after,
      liftSemitones: 0,
    };
  }

  if (!atDropBoundary) {
    return {
      ok: false,
      modulated: true,
      beforeCamelot: before,
      afterCamelot: after,
      liftSemitones: null,
      rule: 'soft.energy_lift',
      hint: `Energy lift (${before} → ${after}) is only allowed at a drop boundary.`,
    };
  }

  for (const st of allowedSemitones) {
    if (transposeCamelot(before, st) === after) {
      return {
        ok: true,
        modulated: true,
        beforeCamelot: before,
        afterCamelot: after,
        liftSemitones: st,
      };
    }
  }

  return {
    ok: false,
    modulated: true,
    beforeCamelot: before,
    afterCamelot: after,
    liftSemitones: null,
    rule: 'soft.energy_lift',
    hint: `Modulation ${before} → ${after} is not in allowed energy-lift semitones [${allowedSemitones.join(', ')}] (Camelot +7 or +2, same letter).`,
  };
}

export interface TempoRatioOptions {
  /** Soft parameter `soft.max_stretch_pct` (default 12). Clamped to `hardCeilingPct` (15). */
  maxStretchPct?: number;
  /** Hard ceiling `hard.stretch_ceiling` (default 15). */
  hardCeilingPct?: number;
}

export interface TempoRatioResult {
  ok: boolean;
  targetBpm: number;
  stemBpm: number;
  ratioLabel: TempoRatioSpec['label'];
  ratioValue: number;
  stretchPct: number;
  needsChop: boolean;
  softWarning: boolean;
  softWarnings: string[];
  hardViolation: boolean;
  rule?: 'hard.tempo_ratio' | 'soft.max_stretch_pct' | 'hard.stretch_ceiling';
  hint?: string;
}

/**
 * `hard.tempo_ratio`, `soft.max_stretch_pct`, `hard.stretch_ceiling` (§8.3):
 * Target BPM `Bt` and stem BPM `Bs` must satisfy for some r ∈ {1, 2, 1/2, 3/2, 2/3, 4/3, 3/4}:
 * `abs(Bt / (r * Bs) - 1) <= hardCeilingPct` (15%), emitting `soft.max_stretch_pct` warning
 * when stretch exceeds `maxStretchPct` (default 12%) while remaining ≤ 15%.
 * Non-power-of-2 ratios (`3:2`, `2:3`, `4:3`, `3:4`) set `needsChop = true`.
 */
export function checkTempoRatio(
  targetBpm: number,
  stemBpm: number,
  options: TempoRatioOptions = {},
): TempoRatioResult {
  if (!Number.isFinite(targetBpm) || targetBpm <= 0) {
    throw new Error(`targetBpm must be a positive finite number, got ${targetBpm}`);
  }
  if (!Number.isFinite(stemBpm) || stemBpm <= 0) {
    throw new Error(`stemBpm must be a positive finite number, got ${stemBpm}`);
  }

  const hardCeilingPct = Math.min(
    options.hardCeilingPct ?? HARD_STRETCH_CEILING_PCT,
    HARD_STRETCH_CEILING_PCT,
  );
  const softMaxPct = Math.min(
    options.maxStretchPct ?? DEFAULT_SOFT_MAX_STRETCH_PCT,
    hardCeilingPct,
  );

  let best: { spec: TempoRatioSpec; stretchPct: number } | null = null;
  for (const spec of TEMPO_RATIOS) {
    const stretchPct = Math.abs(targetBpm / (spec.value * stemBpm) - 1) * 100;
    if (
      best === null ||
      stretchPct < best.stretchPct - 1e-9 ||
      (Math.abs(stretchPct - best.stretchPct) <= 1e-9 &&
        !spec.needsChop &&
        best.spec.needsChop)
    ) {
      best = { spec, stretchPct };
    }
  }

  const chosen = best!;
  const roundedStretch = Math.round(chosen.stretchPct * 1000) / 1000;

  if (chosen.stretchPct > hardCeilingPct + 1e-9) {
    return {
      ok: false,
      targetBpm,
      stemBpm,
      ratioLabel: chosen.spec.label,
      ratioValue: chosen.spec.value,
      stretchPct: roundedStretch,
      needsChop: chosen.spec.needsChop,
      softWarning: false,
      softWarnings: [],
      hardViolation: true,
      rule: 'hard.stretch_ceiling',
      hint: `Minimum stretch ${roundedStretch.toFixed(2)}% (at ${chosen.spec.label}) exceeds hard ceiling ${hardCeilingPct}%.`,
    };
  }

  const softWarn = chosen.stretchPct > softMaxPct + 1e-9;

  return {
    ok: true,
    targetBpm,
    stemBpm,
    ratioLabel: chosen.spec.label,
    ratioValue: chosen.spec.value,
    stretchPct: roundedStretch,
    needsChop: chosen.spec.needsChop,
    softWarning: softWarn,
    softWarnings: softWarn ? ['soft.max_stretch_pct'] : [],
    hardViolation: false,
    ...(softWarn
      ? {
          rule: 'soft.max_stretch_pct' as const,
          hint: `Stretch ${roundedStretch.toFixed(2)}% (at ${chosen.spec.label}) exceeds soft target ${softMaxPct}% (within ${hardCeilingPct}% hard ceiling).`,
        }
      : chosen.spec.needsChop
        ? {
            hint: `Non-power-of-2 ratio ${chosen.spec.label} requires rhythmic beat/phrase chopping rather than straight stretch.`,
          }
        : {}),
  };
}

export interface MidiNote {
  pitch: number; // MIDI 0..127
  startBeat: number; // >= 0
  durationBeats: number; // > 0
  velocity?: number;
}

export interface MidiScaleOptions {
  camelot: string;
  scale?: ScaleName;
  trackName?: string;
  subMinMidi?: number;
  beatsPerBar?: number;
}

export type MidiViolationKind =
  | 'out_of_scale'
  | 'sub_bass_floor'
  | 'sub_bass_polyphony'
  | 'low_register_interval';

export interface MidiScaleViolation {
  kind: MidiViolationKind;
  noteIndex: number;
  otherNoteIndex?: number;
  pitch: number;
  startBeat: number;
  message: string;
}

export interface MidiScaleResult {
  ok: boolean;
  rule?: 'hard.midi_scale';
  camelot: string;
  scale: ScaleName;
  violations: MidiScaleViolation[];
  hint?: string;
}

/**
 * `hard.midi_scale` (§8.3):
 * - Every note's pitch class must be in the genre-configured scale (`natural_minor`,
 *   `phrygian`, `harmonic_minor`, `dorian`, `minor_pentatonic`, `major`), except
 *   passing tones ≤ 1/8 bar approached and left by step (1–2 semitones).
 * - On `Sub_Bass`: monophonic (allowing ≤ 1/16-bar legato glide overlap when strictly
 *   sequential) and no note below `sub_min_midi` (default MIDI 25 = C#1).
 * - Two simultaneous notes both below E2 (MIDI 40, 82.4 Hz) must be ≥ 12 semitones apart.
 */
export function checkMidiScale(
  notes: readonly MidiNote[],
  options: MidiScaleOptions,
): MidiScaleResult {
  const parsed = parseCamelot(options.camelot);
  const scale: ScaleName =
    options.scale ?? (parsed.letter === 'A' ? 'natural_minor' : 'major');
  const rootPc = camelotToRootPitchClass(parsed.code);
  const allowedPcs = new Set(
    SCALE_INTERVALS[scale].map((interval) => (rootPc + interval) % 12),
  );
  const beatsPerBar = options.beatsPerBar ?? 4;
  const maxPassingBeats = beatsPerBar / 8; // 0.5 beats in 4/4
  const maxLegatoOverlapBeats = beatsPerBar / 16; // 0.25 beats in 4/4
  const subMinMidi = options.subMinMidi ?? SUB_BASS_MIN_MIDI;
  const isSubBass = options.trackName === 'Sub_Bass';

  const indexed = notes
    .map((note, idx) => ({ note, idx }))
    .sort((a, b) => {
      if (a.note.startBeat !== b.note.startBeat) {
        return a.note.startBeat - b.note.startBeat;
      }
      return a.note.pitch - b.note.pitch;
    });

  const violations: MidiScaleViolation[] = [];

  // 1. Scale check (with passing-tone exception) & Sub_Bass floor check
  for (let i = 0; i < indexed.length; i++) {
    const { note, idx } = indexed[i]!;
    const pc = ((note.pitch % 12) + 12) % 12;

    if (isSubBass && note.pitch < subMinMidi) {
      violations.push({
        kind: 'sub_bass_floor',
        noteIndex: idx,
        pitch: note.pitch,
        startBeat: note.startBeat,
        message: `Sub_Bass note MIDI ${note.pitch} is below floor MIDI ${subMinMidi} (C#1).`,
      });
    }

    if (!allowedPcs.has(pc)) {
      let validPassingTone = false;
      if (note.durationBeats <= maxPassingBeats + 1e-6 && i > 0 && i < indexed.length - 1) {
        const prev = indexed[i - 1]!.note;
        const next = indexed[i + 1]!.note;
        const prevPc = ((prev.pitch % 12) + 12) % 12;
        const nextPc = ((next.pitch % 12) + 12) % 12;
        const stepFromPrev = Math.abs(note.pitch - prev.pitch);
        const stepToNext = Math.abs(next.pitch - note.pitch);
        const prevEnd = prev.startBeat + prev.durationBeats;
        const noteEnd = note.startBeat + note.durationBeats;
        const contiguousPrev =
          note.startBeat >= prev.startBeat - 1e-6 &&
          note.startBeat <= prevEnd + maxPassingBeats + 1e-6;
        const contiguousNext =
          next.startBeat >= note.startBeat - 1e-6 &&
          next.startBeat <= noteEnd + maxPassingBeats + 1e-6;

        if (
          allowedPcs.has(prevPc) &&
          allowedPcs.has(nextPc) &&
          stepFromPrev >= 1 &&
          stepFromPrev <= 2 &&
          stepToNext >= 1 &&
          stepToNext <= 2 &&
          contiguousPrev &&
          contiguousNext
        ) {
          validPassingTone = true;
        }
      }

      if (!validPassingTone) {
        violations.push({
          kind: 'out_of_scale',
          noteIndex: idx,
          pitch: note.pitch,
          startBeat: note.startBeat,
          message: `Note MIDI ${note.pitch} (pitch class ${pc}) is outside ${parsed.code} ${scale}.`,
        });
      }
    }
  }

  // 2. Pairwise overlap checks: Sub_Bass monophony/legato & low-register octave rule (< E2)
  for (let i = 0; i < indexed.length; i++) {
    const a = indexed[i]!;
    const aEnd = a.note.startBeat + a.note.durationBeats;

    for (let j = i + 1; j < indexed.length; j++) {
      const b = indexed[j]!;
      if (b.note.startBeat >= aEnd - 1e-6) {
        break; // sorted by startBeat, so no further overlaps with `a`
      }

      const bEnd = b.note.startBeat + b.note.durationBeats;
      const overlap = Math.min(aEnd, bEnd) - b.note.startBeat;
      if (overlap <= 1e-6) continue;

      const sameStart = Math.abs(b.note.startBeat - a.note.startBeat) <= 1e-6;

      if (isSubBass) {
        if (sameStart || overlap > maxLegatoOverlapBeats + 1e-6) {
          violations.push({
            kind: 'sub_bass_polyphony',
            noteIndex: b.idx,
            otherNoteIndex: a.idx,
            pitch: b.note.pitch,
            startBeat: b.note.startBeat,
            message: sameStart
              ? `Sub_Bass must be monophonic (simultaneous notes MIDI ${a.note.pitch} and ${b.note.pitch} at beat ${b.note.startBeat}).`
              : `Sub_Bass overlap (${overlap.toFixed(3)} beats) exceeds 1/16-bar legato glide limit (${maxLegatoOverlapBeats} beats).`,
          });
        }
        // Legitimate ≤ 1/16-bar sequential legato glide on Sub_Bass is permitted
        continue;
      }

      // Low-register octave rule: two simultaneous notes below E2 (MIDI 40) must be ≥ 12 st apart
      if (
        a.note.pitch < LOW_REGISTER_OCTAVE_THRESHOLD_MIDI &&
        b.note.pitch < LOW_REGISTER_OCTAVE_THRESHOLD_MIDI &&
        Math.abs(a.note.pitch - b.note.pitch) < 12
      ) {
        violations.push({
          kind: 'low_register_interval',
          noteIndex: b.idx,
          otherNoteIndex: a.idx,
          pitch: b.note.pitch,
          startBeat: b.note.startBeat,
          message: `Simultaneous low-register notes MIDI ${a.note.pitch} and ${b.note.pitch} below E2 (MIDI ${LOW_REGISTER_OCTAVE_THRESHOLD_MIDI}) must be at least an octave apart.`,
        });
      }
    }
  }

  if (violations.length > 0) {
    return {
      ok: false,
      rule: 'hard.midi_scale',
      camelot: parsed.code,
      scale,
      violations,
      hint: violations[0]!.message,
    };
  }

  return {
    ok: true,
    camelot: parsed.code,
    scale,
    violations: [],
  };
}
