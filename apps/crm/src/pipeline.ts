import { definePlugin, z, type KernelContext } from '@embody/core';
import { deny, entity, noDelete, reference } from './shared.js';
import { relationships } from './relationships.js';
import { activitySchema } from './schemas.js';
import { crmSchema, leadSchema, detailInput, detailSchema } from './crm-schema.js';
export const leads = (ctx: KernelContext) => entity(ctx, 'lead', leadSchema);
const internalRevision = new WeakSet<KernelContext>();
const record = z.object({ id: z.uuid(), data: leadSchema });
async function validate(data: z.output<typeof leadSchema>, ctx: KernelContext) {
  const company = await reference(relationships(ctx).account.get(data.accountId), 'Company');
  if (!data.archived && company.data.status === 'archived') deny('Restore the company before adding or editing an active lead.');
  if (data.contactId) {
    const person = await reference(relationships(ctx).contact.get(data.contactId), 'Contact');
    if (person.data.accountId !== data.accountId) deny('The primary contact must belong to this company.');
  }
}
const saveInput = z.object({ id: z.uuid(), expectedRevision: z.number().int().nonnegative(),
  patch: leadSchema.omit({ revision: true, accountId: true }).partial().strict() }).strict();
const quickInput = z.object({ title: z.string().trim().min(1).max(4000), accountId: z.uuid().nullable().default(null),
  companyName: z.string().trim().max(200).default(''), contactId: z.uuid().nullable().default(null),
  personName: z.string().trim().max(200).default(''), email: z.union([z.email(), z.literal('')]).default(''),
  nextAction: z.string().trim().max(1000).default(''), followUp: z.iso.date().nullable().default(null),
});
export default definePlugin({
  id: 'pipeline', version: '1.0.0', dependsOn: ['relationships'],
  entities: { lead: { schema: leadSchema, description: 'A general CRM lead linked to a company and optional primary contact. Stage is independent of contact status.', indexes: ['accountId', 'stage', 'followUp'] } },
  actions: {
    getWorkspace: { description: 'Open the minimal CRM: pipeline, companies and people. Up to 1000 of each record; truncation is explicit. Organization-scoped projection; grant only to CRM readers.',
      input: z.object({}), output: crmSchema, effect: 'read', idempotent: true,
      handler: async (_input: Record<string, never>, ctx): Promise<z.output<typeof crmSchema>> => {
        // Store list supports 100 rows per page; read one extra to report bounds.
        async function collect<T>(store: { list: (query: { limit: number; offset: number }) => Promise<readonly T[]> }) {
          const rows: T[] = [];
          for (let offset = 0; offset <= 1000; offset += 100) {
            const page = await store.list({ limit: offset === 1000 ? 1 : 100, offset }); rows.push(...page);
            if (page.length < 100 || offset === 1000) break;
          }
          return { rows: rows.slice(0, 1000), truncated: rows.length > 1000 };
        }
        const companies = await collect(relationships(ctx).account);
        const people = await collect(relationships(ctx).contact);
        const records = await collect(leads(ctx));
        return { companies: companies.rows, people: people.rows, leads: records.rows,
          truncated: { companies: companies.truncated, people: people.truncated, leads: records.truncated } };
      },
    },
    getActivity: { description: 'Read the next chronological page of company interactions and attributed CRM changes.', input: detailInput, output: detailSchema, effect: 'read', idempotent: true,
      handler: async ({ accountId, offset }: z.output<typeof detailInput>, ctx) => {
        await relationships(ctx).account.get(accountId);
        const rows = await relationships(ctx).activity.list({ filter: { accountId }, sort: { field: 'sequence', direction: 'asc' }, offset, limit: 51 });
        return { activities: rows.slice(0, 50), nextOffset: rows.length > 50 ? offset + 50 : null };
      },
    },
    quickAdd: { description: 'Atomically create a new lead and optionally its company and person. Existing primary contacts must belong to the selected company.',
      input: quickInput, output: z.object({ id: z.uuid() }), effect: 'write',
      handler: async (input: z.output<typeof quickInput>, ctx) => {
        if (!input.accountId && !input.companyName) deny('Choose a company or enter a new company name.');
        if (input.accountId && input.companyName) deny('Choose an existing company or create a new one.');
        if (input.contactId && input.personName) deny('Choose an existing contact or create a new one.');
        const accountId = input.accountId ?? (await relationships(ctx).account.create({ name: input.companyName, website: null, source: 'direct', status: 'active', notes: '' })).id;
        const contactId = input.contactId ?? (input.personName ? (await relationships(ctx).contact.create({ accountId, name: input.personName, email: input.email, phone: '', jobTitle: '', status: 'new', role: 'other' })).id : null);
        const created = await leads(ctx).create(leadSchema.parse({ title: input.title, accountId, contactId, nextAction: input.nextAction, followUp: input.followUp }));
        return { id: created.id };
      },
    },
    saveLead: { description: 'Edit, move, archive or restore a lead using its last-read revision. Reopening won/lost leads is allowed and recorded in history.',
      input: saveInput, output: z.object({ id: z.uuid() }), effect: 'write',
      handler: async ({ id, expectedRevision, patch }: z.output<typeof saveInput>, ctx) => {
        const current = await leads(ctx).get(id);
        if (current.data.revision !== expectedRevision) deny('This lead changed. Refresh before saving.');
        await leads(ctx).update(id, patch); return { id };
      },
    },
  },
  hooks: {
    'pipeline.lead.beforeCreate': async (payload, ctx) => {
      const { data } = z.object({ data: leadSchema }).parse(payload);
      if (data.revision !== 0) deny('New lead revisions must start at zero.');
      await validate(data, ctx);
    },
    'pipeline.lead.beforeUpdate': async (payload, ctx) => {
      const { current, patch } = z.object({ current: record, patch: leadSchema.partial() }).parse(payload);
      if (patch.revision !== undefined) { if (internalRevision.has(ctx)) return; deny('Lead revision is server-owned.'); }
      if (patch.accountId && patch.accountId !== current.data.accountId) deny('Lead company is immutable.');
      await validate(leadSchema.parse({ ...current.data, ...patch }), ctx);
    },
    'pipeline.lead.afterUpdate': async (payload, ctx) => {
      const { current, updated } = z.object({ current: record, updated: record }).parse(payload);
      if (internalRevision.has(ctx)) return;
      const revision = current.data.revision + 1;
      internalRevision.add(ctx);
      try { await leads(ctx).update(updated.id, { revision }); } finally { internalRevision.delete(ctx); }
      Object.assign((payload as { updated: { data: object } }).updated.data, { revision });
      if (current.data.stage !== updated.data.stage || current.data.archived !== updated.data.archived)
        await relationships(ctx).activity.create(activitySchema.parse({ accountId: updated.data.accountId, leadId: updated.id,
          kind: 'note', body: current.data.stage !== updated.data.stage ? `${updated.data.title}: ${current.data.stage} → ${updated.data.stage}` : `${updated.data.title}: ${updated.data.archived ? 'archived' : 'restored'}` }));
    },
    'pipeline.lead.beforeDelete': noDelete,
  },
});
