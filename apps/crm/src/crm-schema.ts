import { z } from 'zod';
import { accountSchema, contactSchema, activitySchema, defaulted, text } from './schemas.js';
export const leadStage = z.enum(['new', 'contacted', 'qualified', 'proposal', 'won', 'lost']);
export const leadSchema = z.object({
  title: text, accountId: z.uuid(), contactId: defaulted(z.uuid().nullable(), null),
  stage: defaulted(leadStage, 'new'), notes: defaulted(z.string().max(4000), ''),
  nextAction: defaulted(z.string().trim().max(1000), ''), followUp: defaulted(z.iso.date().nullable(), null),
  archived: defaulted(z.boolean(), false), revision: defaulted(z.number().int().nonnegative(), 0),
});
const row = <S extends z.ZodType>(schema: S) => z.object({ id: z.uuid(), data: schema, updatedAt: z.string() });
export const crmSchema = z.object({
  companies: z.array(row(accountSchema)), people: z.array(row(contactSchema)), leads: z.array(row(leadSchema)),
  truncated: z.object({ companies: z.boolean(), people: z.boolean(), leads: z.boolean() }),
});
export const detailInput = z.object({ accountId: z.uuid(), offset: z.number().int().nonnegative().default(0) });
export const detailSchema = z.object({ activities: z.array(z.object({ id: z.uuid(), data: activitySchema, createdAt: z.string() })), nextOffset: z.number().nullable() });
export type CrmWorkspace = z.output<typeof crmSchema>;
export type Lead = z.output<typeof leadSchema>;
export type Company = CrmWorkspace['companies'][number];
export type Person = CrmWorkspace['people'][number];
export type LeadRecord = CrmWorkspace['leads'][number];
export const crmTargets = ['pipeline.getWorkspace', 'pipeline.getActivity', 'pipeline.quickAdd', 'pipeline.saveLead',
  'relationships.account.create', 'relationships.account.update', 'relationships.contact.create', 'relationships.contact.update', 'relationships.activity.create'] as const;
