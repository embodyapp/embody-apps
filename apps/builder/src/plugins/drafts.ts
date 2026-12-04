import { definePlugin, z } from '@embody/core';
import { draftSchema } from '../schemas.js';
import { checkDraft, DraftSchema, rowsFromSamples, type Draft } from '../spec.js';
import { deny, drafts, latestDraft } from '../shared.js';

const record = z.object({ id: z.string(), data: draftSchema });
function validate(spec: Draft) {
  const problems = checkDraft(spec);
  if (problems.length) deny(`The app spec has problems: ${problems.join(' ')}`);
}

const saveInput = z.object({
  id: z.string().optional().describe('Omit to start a new draft; pass it to replace that draft\'s spec.'),
  spec: DraftSchema,
});

/** Stores app drafts. Every write path, generated CRUD included, must carry a valid spec. */
export default definePlugin({
  id: 'drafts', version: '0.1.0',
  entities: { draft: { schema: draftSchema, description: 'An app being designed: its spec and preview sample rows.', indexes: ['status'] } },
  actions: {
    save: {
      title: 'Save app draft',
      description: 'Create a draft, or replace a draft\'s spec. Sample rows reset to the spec\'s samples. Then call preview.show to see it.',
      input: saveInput,
      handler: async ({ id, spec }: z.output<typeof saveInput>, ctx) => {
        const previous = (await latestDraft(ctx))?.data.savedAt;
        const now = Date.now();
        const savedAt = new Date(previous ? Math.max(now, Date.parse(previous) + 1) : now).toISOString();
        const data = { name: spec.appName, spec, rows: rowsFromSamples(spec), savedAt };
        return id ? drafts(ctx).update(id, data) : drafts(ctx).create({ ...data, status: 'editing' });
      },
    },
  },
  hooks: {
    'drafts.draft.beforeCreate': (payload) => {
      const { data } = z.object({ data: draftSchema }).parse(payload);
      if (data.status === 'deployed') deny('Only publishing can mark a draft deployed.');
      validate(data.spec);
    },
    'drafts.draft.beforeUpdate': (payload) => {
      const { current, patch } = z.object({ current: record, patch: draftSchema.partial() }).parse(payload);
      if (patch.status === 'deployed' && current.data.status !== 'deployed') deny('Only publishing can mark a draft deployed.');
      if (patch.spec) validate(patch.spec);
    },
  },
});
