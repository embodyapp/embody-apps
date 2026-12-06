import type { Draft } from './spec.js';

type Field = Draft['entity']['fields'][number];
type Tone = Field['choices'][number]['tone'];
const field = (name: string, label: string, type: Field['type'], role: Field['role']): Field => ({ name, label, type, role, choices: [] });
const choice = (name: string, label: string, role: Field['role'], choices: [string, string, Tone][]): Field =>
  ({ name, label, type: 'choice', role, choices: choices.map(([value, text, tone]) => ({ value, label: text, tone })) });
const row = (values: Record<string, string>) => ({ values: Object.entries(values).map(([f, value]) => ({ field: f, value })) });

/** Starter specs. Agents copy one, change it, and save it with drafts.save. */
export const TEMPLATES: Readonly<Record<string, Draft>> = {
  bookings: {
    appName: 'Bookings', appId: 'bookings', description: 'Upcoming meetings people booked with you.',
    entity: { name: 'booking', fields: [
      field('invitee', 'Invitee', 'text', 'title'), field('eventType', 'Event type', 'text', 'subtitle'),
      field('date', 'Date', 'date', 'hidden'), field('startTime', 'Start time', 'time', 'subtitle'),
      field('email', 'Email', 'text', 'detail'),
      choice('status', 'Status', 'status', [['scheduled', 'Scheduled', 'neutral'], ['confirmed', 'Confirmed', 'info'], ['completed', 'Completed', 'success'], ['cancelled', 'Cancelled', 'danger']]),
    ] },
    view: { kind: 'list', title: 'Upcoming bookings', groupBy: 'date' },
    buttons: [
      { label: 'Confirm', field: 'status', value: 'confirmed', style: 'primary', showWhen: ['scheduled'] },
      { label: 'Mark completed', field: 'status', value: 'completed', style: 'secondary', showWhen: ['confirmed'] },
      { label: 'Cancel', field: 'status', value: 'cancelled', style: 'destructive', showWhen: ['scheduled', 'confirmed'] },
    ],
    samples: [
      row({ invitee: 'Maria Lopez', eventType: '30 minute meeting', date: '2026-12-07', startTime: '10:00', email: 'maria@example.com', status: 'scheduled' }),
      row({ invitee: 'James Chen', eventType: '15 minute chat', date: '2026-12-07', startTime: '14:30', email: 'james@example.com', status: 'confirmed' }),
      row({ invitee: 'Priya Shah', eventType: 'Onboarding call', date: '2026-12-08', startTime: '09:00', email: 'priya@example.com', status: 'scheduled' }),
    ],
    previewPrompt: 'What bookings do I have coming up?',
  },
  'time-off': {
    appName: 'Time off', appId: 'time-off', description: 'Request and approve time off.',
    entity: { name: 'request', fields: [
      field('person', 'Person', 'text', 'title'), field('startDate', 'From', 'date', 'subtitle'),
      field('endDate', 'To', 'date', 'subtitle'), field('reason', 'Reason', 'text', 'detail'),
      choice('status', 'Status', 'status', [['pending', 'Waiting for approval', 'warning'], ['approved', 'Approved', 'success'], ['declined', 'Declined', 'danger']]),
    ] },
    view: { kind: 'card', title: 'Time off request', groupBy: '' },
    buttons: [
      { label: 'Approve', field: 'status', value: 'approved', style: 'primary', showWhen: ['pending'] },
      { label: 'Decline', field: 'status', value: 'declined', style: 'destructive', showWhen: ['pending'] },
    ],
    samples: [row({ person: 'Dana Levi', startDate: '2026-12-21', endDate: '2026-12-24', reason: 'Family trip', status: 'pending' })],
    previewPrompt: 'Show me Dana\'s time off request',
  },
  tickets: {
    appName: 'Support tickets', appId: 'tickets', description: 'Track customer support tickets.',
    entity: { name: 'ticket', fields: [
      field('title', 'Title', 'text', 'title'), field('customer', 'Customer', 'text', 'subtitle'),
      choice('priority', 'Priority', 'subtitle', [['low', 'Low priority', 'neutral'], ['normal', 'Normal priority', 'neutral'], ['urgent', 'Urgent', 'danger']]),
      choice('status', 'Status', 'status', [['open', 'Open', 'info'], ['waiting', 'Waiting on customer', 'warning'], ['closed', 'Closed', 'success']]),
    ] },
    view: { kind: 'list', title: 'Support tickets', groupBy: 'status' },
    buttons: [
      { label: 'Close', field: 'status', value: 'closed', style: 'primary', showWhen: ['open', 'waiting'] },
      { label: 'Escalate', field: 'priority', value: 'urgent', style: 'secondary', showWhen: ['low', 'normal'] },
    ],
    samples: [
      row({ title: 'Cannot log in', customer: 'Acme', priority: 'urgent', status: 'open' }),
      row({ title: 'Invoice missing', customer: 'Globex', priority: 'low', status: 'waiting' }),
      row({ title: 'Export is slow', customer: 'Initech', priority: 'normal', status: 'open' }),
    ],
    previewPrompt: 'List my support tickets',
  },
};

