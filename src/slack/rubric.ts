import { z } from 'zod';

/** Day-one Slack rubric (ADR). */
export const rubricSchema = z.object({
  hook_strength: z.number().int().min(1).max(5),
  dancefloor_energy: z.number().int().min(1).max(5),
  brand_fit: z.number().int().min(1).max(5),
  release_ready: z.boolean(),
  overall: z.number().int().min(1).max(5),
  note: z.string().optional().default(''),
  decision: z.enum(['accept', 'reject', 'abstain']),
});

export type RubricGrade = z.infer<typeof rubricSchema>;

export function formatRubricPrompt(opts: {
  title?: string;
  ingestItemId: string;
}): string {
  const title = opts.title ?? 'untitled';
  return [
    `*World Famous DJ — grade this* (\`${opts.ingestItemId}\`)`,
    `Track: *${title}*`,
    '',
    'Reply with a grade (modal/slash TBD). Fields:',
    '• Hook strength 1–5',
    '• Dancefloor energy 1–5',
    '• Brand / signature fit 1–5',
    '• Release-ready? yes/no',
    '• Overall 1–5',
    '• Note (optional)',
    '• Decision: accept | reject',
  ].join('\n');
}
