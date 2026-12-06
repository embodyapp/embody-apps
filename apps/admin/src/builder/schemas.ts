import { z } from 'zod';
import { DraftSchema, RowSchema } from './spec.js';

export const ChatTurnSchema = z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000) });

/** One app being designed: its spec, the preview's sample rows and the design chat. */
export const draftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  // No .default(): Zod partial() would refill defaults on every update patch.
  status: z.enum(['editing', 'exported', 'deployed', 'discarded']),
  spec: DraftSchema,
  rows: z.array(RowSchema).max(50),
  history: z.array(ChatTurnSchema).max(80),
  /** Set by drafts.save, strictly increasing, so "the latest draft" is well defined. */
  savedAt: z.iso.datetime(),
  /** Set on an edit of a published app (`publish.edit`): its deployment, and the release it started from. */
  appDeploymentId: z.string().max(64).optional(),
  baseReleaseId: z.string().max(64).optional(),
});
export type DraftRecordData = z.output<typeof draftSchema>;

/** Props shared by `preview.show`, `preview.press` and the preview view (one schema object). */
export const previewSchema = z.object({
  draftId: z.string(),
  name: z.string(),
  spec: DraftSchema,
  rows: z.array(RowSchema),
});
export type PreviewProps = z.output<typeof previewSchema>;
