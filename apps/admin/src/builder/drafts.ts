import { definePlugin, z, type KernelContext } from '@embody/core';
import { draftSchema } from './schemas.js';
import { checkDraft, DraftSchema, rowsFromSamples, type Draft } from './spec.js';
import { deny, drafts, latestDraft } from './store.js';
import { isPublisher } from '../publish/guard.js';

const record = z.object({ id: z.string(), data: draftSchema });
function validate(spec: Draft) {
  const problems = checkDraft(spec);
  if (problems.length) deny(`The app spec has problems: ${problems.join(' ')}`);
}

/** Create a draft or replace its spec; sample rows reset to the spec's samples. History is kept. */
export async function saveDraft(ctx: KernelContext, spec: Draft, id?: string) {
  // An edit of a published app keeps its identity: the app id, name and record name.
  const current = id ? await drafts(ctx).get(id) : null;
  if (current?.data.appDeploymentId) spec = keepIdentity(current.data.spec, spec);
  const previous = (await latestDraft(ctx))?.data.savedAt;
  const now = Date.now();
  const savedAt = new Date(previous ? Math.max(now, Date.parse(previous) + 1) : now).toISOString();
  const data = { name: spec.appName, spec, rows: rowsFromSamples(spec), savedAt };
  return id ? drafts(ctx).update(id, data) : drafts(ctx).create({ ...data, status: 'editing', history: [] });
}

const keepIdentity = (base: Draft, spec: Draft): Draft =>
  ({ ...spec, appId: base.appId, appName: base.appName, entity: { ...spec.entity, name: base.entity.name } });
const sameIdentity = (a: Draft, b: Draft) => a.appId === b.appId && a.appName === b.appName && a.entity.name === b.entity.name;

const saveInput = z.object({
  id: z.string().optional().describe('Omit to start a new draft; pass it to replace that draft\'s spec.'),
  spec: DraftSchema,
});

/** Stores app drafts. Every write path, generated CRUD included, must carry a valid spec. */
export default definePlugin({
  id: 'drafts', version: '0.1.0',
  entities: { draft: { schema: draftSchema, description: 'An app being designed: its spec and preview sample rows.', indexes: ['status', 'appDeploymentId'] } },
  actions: {
    save: {
      title: 'Save app draft',
      description: 'Create a draft, or replace a draft\'s spec. Sample rows reset to the spec\'s samples. Then call preview.show to see it.',
      input: saveInput,
      handler: ({ id, spec }: z.output<typeof saveInput>, ctx) => saveDraft(ctx, spec, id),
    },
  },
  hooks: {
    'drafts.draft.beforeCreate': (payload) => {
      const { data } = z.object({ data: draftSchema }).parse(payload);
      if (data.status === 'deployed') deny('Only publishing can mark a draft deployed.');
      if ((data.appDeploymentId || data.baseReleaseId) && !isPublisher()) deny('Edits of published apps start with publish.edit.');
      validate(data.spec);
    },
    'drafts.draft.beforeUpdate': (payload) => {
      const { current, patch } = z.object({ current: record, patch: draftSchema.partial() }).parse(payload);
      if (patch.status === 'deployed' && current.data.status !== 'deployed' && !isPublisher()) deny('Only publishing can mark a draft deployed.');
      if (patch.spec) validate(patch.spec);
      if (('appDeploymentId' in patch || 'baseReleaseId' in patch) && !isPublisher()) deny('Only publishing links a draft to a published app.');
      if (current.data.appDeploymentId && patch.spec && !sameIdentity(current.data.spec, patch.spec))
        deny('While editing a published app, its id, name and record name stay the same.');
    },
  },
});
