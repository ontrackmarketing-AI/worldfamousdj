/**
 * Export Neon → versioned Drive package manifests.
 * Run: npm run job:export
 *
 * Manifests: preferences, accept_reject, audio_pairs, lesson_outcomes
 * Actor filter defaults to curator + collaborator (never crowd).
 */
import { config } from '../config.js';

export type ExportManifestName =
  | 'preferences'
  | 'accept_reject'
  | 'audio_pairs'
  | 'lesson_outcomes';

export type DatasetExportPlan = {
  versionLabel: string;
  drivePath: string;
  actorFilter: Array<'curator' | 'collaborator'>;
  manifests: ExportManifestName[];
};

export function buildExportPlan(versionLabel: string): DatasetExportPlan {
  const safe = versionLabel.replace(/[^a-zA-Z0-9._-]/g, '_');
  return {
    versionLabel: safe,
    drivePath: `${config.GDRIVE_DATASETS_PATH}/v${safe}`,
    actorFilter: ['curator', 'collaborator'],
    manifests: ['preferences', 'accept_reject', 'audio_pairs', 'lesson_outcomes'],
  };
}

export async function runExport(versionLabel: string): Promise<DatasetExportPlan> {
  const plan = buildExportPlan(versionLabel);

  // TODO:
  // 1. Query feedback_events WHERE actor_type = ANY(actorFilter)
  // 2. Write JSONL manifests under LOCAL_MEDIA_ROOT then sync to Drive
  // 3. INSERT dataset_exports with checksum + row_counts

  console.log('[export] plan (stub — no DB write yet)', plan);
  return plan;
}

const version = process.argv[2] ?? `0.0.0-dev-${Date.now()}`;
await runExport(version);
