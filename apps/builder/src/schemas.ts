import { z } from 'zod';
import { DraftSchema, RowSchema } from './spec.js';

/** One app being designed. `rows` are the preview's sample records; nothing real is stored. */
export const draftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  // No .default(): Zod partial() would refill defaults on every update patch.
  status: z.enum(['editing', 'exported', 'deployed']),
  spec: DraftSchema,
  rows: z.array(RowSchema).max(50),
  /** Set by drafts.save, strictly increasing, so "the latest draft" is well defined. */
  savedAt: z.iso.datetime(),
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
