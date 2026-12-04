import { definePlugin, NotFoundError, z } from '@embody/core';
import { DraftSchema, type Draft } from '../spec.js';

const choice = (name: string, label: string, choices: string[]) => ({ name, label, type: 'choice' as const, choices });
const text = (name: string, label: string, type: 'text' | 'date' | 'number' = 'text') => ({ name, label, type, choices: [] });
const row = (values: Record<string, string>) => ({ values: Object.entries(values).map(([field, value]) => ({ field, value })) });

/** Starter specs. Agents copy one, change it, and save it with drafts.save. */
export const TEMPLATES: Readonly<Record<string, Draft>> = {
  'time-off': {
    appName: 'Time Off', appId: 'time-off', description: 'Request and approve time off.',
    entity: { name: 'request', fields: [text('person', 'Person'), text('startDate', 'From', 'date'), text('endDate', 'To', 'date'),
      choice('status', 'Status', ['pending', 'approved', 'declined'])] },
    view: { kind: 'card', title: 'Time off request', shownFields: ['person', 'startDate', 'endDate', 'status'] },
    buttons: [{ label: 'Approve', field: 'status', value: 'approved' }, { label: 'Decline', field: 'status', value: 'declined' }],
    samples: [row({ person: 'Dana', startDate: '2026-12-21', endDate: '2026-12-24', status: 'pending' })],
    previewPrompt: 'Show me Dana\'s time off request',
  },
  tickets: {
    appName: 'Support Tickets', appId: 'tickets', description: 'Track customer support tickets.',
    entity: { name: 'ticket', fields: [text('title', 'Title'), text('customer', 'Customer'),
      choice('priority', 'Priority', ['low', 'normal', 'urgent']), choice('status', 'Status', ['open', 'waiting', 'closed'])] },
    view: { kind: 'list', title: 'Open tickets', shownFields: ['title', 'customer', 'priority', 'status'] },
    buttons: [{ label: 'Close', field: 'status', value: 'closed' }, { label: 'Escalate', field: 'priority', value: 'urgent' }],
    samples: [row({ title: 'Cannot log in', customer: 'Acme', priority: 'normal', status: 'open' }),
      row({ title: 'Invoice missing', customer: 'Globex', priority: 'low', status: 'waiting' })],
    previewPrompt: 'List my open tickets',
  },
  approvals: {
    appName: 'Purchase Approvals', appId: 'approvals', description: 'Approve purchase requests over a limit.',
    entity: { name: 'purchase', fields: [text('item', 'Item'), text('amount', 'Amount', 'number'), text('requester', 'Requested by'),
      choice('decision', 'Decision', ['waiting', 'approved', 'rejected'])] },
    view: { kind: 'list', title: 'Purchases waiting for you', shownFields: ['item', 'amount', 'requester', 'decision'] },
    buttons: [{ label: 'Approve', field: 'decision', value: 'approved' }, { label: 'Reject', field: 'decision', value: 'rejected' }],
    samples: [row({ item: 'Standing desk', amount: '640', requester: 'Lee', decision: 'waiting' }),
      row({ item: 'Conference ticket', amount: '1200', requester: 'Sam', decision: 'waiting' })],
    previewPrompt: 'What purchases are waiting for my approval?',
  },
};

const summary = z.object({ id: z.string(), name: z.string(), description: z.string(), view: z.enum(['card', 'list']) });
const getInput = z.object({ id: z.string() });

export default definePlugin({
  id: 'templates', version: '0.1.0',
  actions: {
    list: {
      title: 'List app templates', effect: 'read', idempotent: true,
      description: 'Starter app specs to copy into drafts.save.',
      input: z.object({}), output: z.array(summary),
      handler: () => Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.appName, description: t.description, view: t.view.kind })),
    },
    get: {
      title: 'Get an app template', effect: 'read', idempotent: true,
      description: 'The full spec of one template.',
      input: getInput, output: DraftSchema,
      handler: ({ id }: z.output<typeof getInput>) => {
        const template = TEMPLATES[id];
        if (!template) throw new NotFoundError(`No template "${id}". Call templates.list.`);
        return template;
      },
    },
  },
});
