import { z } from 'zod';
import { e9DatasetEntrySchema, type E9EvalReport } from '../../src/rag/retrieve.js';

export const realE9EntrySchema = e9DatasetEntrySchema.extend({ cross_modal: z.boolean() });
export type RealE9Entry = z.infer<typeof realE9EntrySchema>;
const LANES = ['L1','L2','L3','L4'] as const;

/** Require explicitly marked cross-modal coverage before querying the corpus. */
export function validateRealE9Coverage(rows: readonly RealE9Entry[]): void {
  if (rows.length !== 20 || new Set(rows.map(row => row.id)).size !== 20 ||
      !LANES.every(lane => rows.filter(row => row.lane === lane).length === 5)) {
    throw Error('E9 requires 20 distinct briefs, five in each L1-L4 lane');
  }
  if (!rows.some(row => row.cross_modal)) {
    throw Error('A-05 requires a nonempty explicitly marked cross-modal subset');
  }
}

export function assessA05(rows: readonly RealE9Entry[], full: E9EvalReport, ablated: E9EvalReport) {
  validateRealE9Coverage(rows);
  const fullById = new Map(full.entries.map(entry => [entry.id, entry]));
  const ablatedById = new Map(ablated.entries.map(entry => [entry.id, entry]));
  if (full.entries.length !== rows.length || ablated.entries.length !== rows.length ||
      fullById.size !== rows.length || ablatedById.size !== rows.length ||
      rows.some(row => !fullById.has(row.id) || !ablatedById.has(row.id))) {
    throw Error('A-05 reports must contain the same unique brief IDs as the judged dataset');
  }
  const subset = rows.filter(row => row.cross_modal);
  const average = (entries: Map<string, E9EvalReport['entries'][number]>) =>
    subset.reduce((sum,row) => sum + entries.get(row.id)!.recallAtK, 0) / subset.length;
  const crossModalFull = average(fullById), crossModalAudioDisabled = average(ablatedById);
  const overallNonRegression = full.meanRecallAt8 >= ablated.meanRecallAt8;
  const crossModalImprovement = crossModalFull > crossModalAudioDisabled;
  return { crossModalIds: subset.map(row => row.id), crossModalCount: subset.length,
    crossModalByLane: Object.fromEntries(LANES.map(lane => [lane, subset.filter(row => row.lane === lane).length])),
    fullOverall: full.meanRecallAt8, audioDisabledOverall: ablated.meanRecallAt8,
    overallDelta: full.meanRecallAt8 - ablated.meanRecallAt8, overallNonRegression,
    crossModalFull, crossModalAudioDisabled, crossModalDelta: crossModalFull - crossModalAudioDisabled,
    crossModalImprovement, passed: overallNonRegression && crossModalImprovement };
}
