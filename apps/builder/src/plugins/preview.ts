import { definePlugin, NotFoundError, z, type KernelContext } from '@embody/core';
import { previewSchema, type PreviewProps } from '../schemas.js';
import { applyButton, buttonId, type Row } from '../spec.js';
import { deny, drafts, latestDraft } from '../shared.js';

async function load(ctx: KernelContext, draftId?: string) {
  if (draftId) return drafts(ctx).get(draftId);
  // The view's refresh sends no input, so it always reopens the most recently saved draft.
  const latest = await latestDraft(ctx);
  if (!latest) throw new NotFoundError('No drafts yet. Save one with drafts.save first.');
  return latest;
}
const props = (record: Awaited<ReturnType<typeof load>>): PreviewProps =>
  ({ draftId: record.id, name: record.data.name, spec: record.data.spec, rows: record.data.rows });

const showInput = z.object({ draftId: z.string().optional().describe('Defaults to the most recently edited draft.') });
const pressInput = z.object({ draftId: z.string(), rowId: z.string(), button: z.string() });

/** Shows a draft the way its view will look in chat. Buttons change only the draft's sample rows. */
export default definePlugin({
  id: 'preview', version: '0.1.0', dependsOn: ['drafts'],
  actions: {
    show: {
      title: 'Preview app draft', effect: 'read',
      description: 'Render a draft\'s view with its sample rows, as it will appear in chat.',
      input: showInput, output: previewSchema,
      handler: async ({ draftId }: z.output<typeof showInput>, ctx) => props(await load(ctx, draftId)),
    },
    press: {
      title: 'Press a preview button',
      description: 'Simulate a draft button on one sample row. Changes sample data only, never the spec.',
      input: pressInput, output: previewSchema,
      handler: async ({ draftId, rowId, button }: z.output<typeof pressInput>, ctx) => {
        const record = await load(ctx, draftId);
        const { spec, rows } = record.data;
        if (!spec.buttons.some(b => buttonId(b.label) === buttonId(button))) deny(`The draft has no "${button}" button.`);
        if (!rows.some(row => row.id === rowId)) deny(`The draft has no sample row "${rowId}".`);
        const next = applyButton(spec, rows as Row[], rowId, button);
        return props(await drafts(ctx).update(record.id, { rows: next }));
      },
    },
  },
});
