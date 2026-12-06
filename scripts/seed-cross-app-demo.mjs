// All writes use authenticated app actions. Pass --deployed for the Cloud Run demo.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--deployed') || args.length > 1) throw new Error('Usage: node scripts/seed-cross-app-demo.mjs [--deployed]');
const deployed = args.includes('--deployed');
let token;
let gateway;
if (deployed) {
  const config = parseEnv(await readFile(new URL('../apps/gateway/.env', import.meta.url), 'utf8'));
  token = config.DEMO_OWNER_TOKEN;
  gateway = config.EMBODY_GATEWAY_URL;
  if (gateway !== 'https://embody-demo-vtnbajr3sq-lz.a.run.app' || !token) throw new Error('Deployed demo URL/owner credential is missing or unexpected.');
} else {
  const credentials = await readFile(new URL('../apps/kanban/.embody/dev-cli.env', import.meta.url), 'utf8');
  token = /^export EMBODY_TOKEN='([a-f0-9]+)'$/m.exec(credentials)?.[1];
  if (!token) throw new Error('Start pnpm dev:gateway first.');
  gateway = 'http://127.0.0.1:3032';
}
console.log(`Demo seed target: ${gateway}`);
async function call(app, target, input = {}) {
  const response = await fetch(`${gateway}/api/execute/${app}/${target}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input), signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(`${app}.${target}: ${JSON.stringify(result)}`);
  return result;
}
const crm = (target, input) => call('crm', target, input);
const kanban = (target, input) => call('kanban', target, input);
const marker = 'cross-app-demo-v1';
const members = ['Maya Chen · Sales', 'Noah Levy · Solutions', 'Priya Shah · Engineering', 'Alex Morgan · Customer Success'];
const customers = [
  { name: 'Northstar Logistics', key: 'northstar', stage: 'proposal', salesStage: 'proposal', person: 'Sarah Kim', role: 'buyer', job: 'VP Operations',
    other: ['Daniel Brooks', 'technical', 'Head of Platform'], owner: members[0], amount: 240000, date: '2026-10-30',
    title: 'Shipment exception triage', goal: 'Triage 100 synthetic shipment exceptions and create follow-up tasks with an agent in under 10 minutes.',
    notes: 'Flagship demo: pilot passed; Sarah will sign once Daniel accepts the EU data-residency architecture. Target kickoff November 2. Proposed $2,400/month; no agreement yet.',
    next: 'Review EU data-residency architecture with Daniel, then ask Sarah for approval. See Northstar cards on the customer delivery board.' },
  { name: 'Harbor Health', key: 'harbor', stage: 'qualified', salesStage: 'evaluation', person: 'Elena Rossi', role: 'champion', job: 'Director of Support Operations',
    other: ['Marcus Reed', 'technical', 'Security Lead'], owner: members[1], amount: 180000, date: '2026-11-02',
    title: 'Support intake pilot', goal: 'Route 50 synthetic support requests to the correct queue with no real patient data.',
    notes: 'Evaluation uses synthetic support tickets only. Security questionnaire is awaiting review; production requirements are undecided. Proposed $1,800/month.',
    next: 'Review the security questionnaire with Marcus and schedule a synthetic-data pilot with Elena.' },
  { name: 'Lumen Retail', key: 'lumen', stage: 'won', salesStage: 'won', person: 'Owen Patel', role: 'buyer', job: 'COO',
    owner: members[3], amount: 150000, date: '2026-11-02', title: 'Returns operations workspace',
    goal: 'Turn 30 synthetic return requests into assigned review tasks in one agent conversation.',
    notes: 'Demo agreement DEMO-LUMEN-2026-014 accepted at $1,500/month. Pilot passed. Onboarding is waiting for a sample CSV, not yet live.',
    next: 'Collect the synthetic returns CSV from Owen and confirm the November 2 kickoff.' },
  { name: 'Atlas Manufacturing', key: 'atlas', stage: 'contacted', salesStage: 'discovery', person: 'Grace Liu', role: 'champion', job: 'Plant Operations Director',
    owner: members[0], amount: 0, date: '2026-11-03', title: 'Supplier escalation workflow',
    goal: 'Demonstrate supplier escalation routing with synthetic purchase orders.',
    notes: 'Grace replied to the intro. Discovery is booked for November 3; budget and hosting scope are unconfirmed.',
    next: 'Run discovery with Grace and map supplier escalation ownership before proposing a pilot.' },
  { name: 'Cedar Financial', key: 'cedar', stage: 'new', salesStage: 'discovery', person: 'Theo Martin', role: 'other', job: 'Operations Manager',
    owner: members[0], amount: 0, date: '2026-11-04', title: 'Internal approvals discovery',
    goal: 'Identify one internal approvals workflow suitable for a synthetic-data evaluation.',
    notes: 'Inbound demo request. No discovery or evaluation has happened; requirements and budget are unknown.',
    next: 'Qualify Theo’s internal approvals use case and identify the decision maker.' },
  { name: 'Beacon Travel', key: 'beacon', stage: 'lost', salesStage: 'lost', person: 'Amelia Torres', role: 'buyer', job: 'Head of Customer Experience',
    owner: members[0], amount: 0, date: '2026-12-01', title: 'Guest support automation',
    goal: 'Explore agent-assisted guest support triage.',
    notes: 'Closed lost: budget frozen until next quarter. Preserve the relationship; no delivery work or provisioning is planned.',
    next: 'Revisit in December only if Amelia confirms budget has reopened.' },
];

// Discover existing data first; reruns add missing seed records and preserve demo edits.
const existing = await crm('pipeline.getWorkspace');
const opportunities = await crm('sales.opportunity.list', { limit: 100, offset: 0 });
const accounts = new Map(existing.companies.map(row => [row.data.name, row]));
const links = new Map();
for (const c of customers) {
  let account = accounts.get(c.name);
  if (account && account.data.source !== marker) throw new Error(`Refusing to reuse a non-demo company: ${c.name}`);
  if (!account) account = await crm('relationships.account.create', { data: {
    name: c.name, website: `https://${c.key}.example`, source: marker, status: 'active',
    notes: `Fictional customer of Embody. ${c.notes}\nTeam: ${members.join('; ')}. Synthetic demo only.`,
  } });
  const contacts = [];
  for (const [name, role, jobTitle] of [[c.person, c.role, c.job], ...(c.other ? [c.other] : [])]) {
    let person = existing.people.find(row => row.data.accountId === account.id && row.data.name === name);
    if (!person) person = await crm('relationships.contact.create', { data: {
      accountId: account.id, name, email: `${name.toLowerCase().replaceAll(' ', '.')}@${c.key}.example`,
      role, jobTitle, status: c.stage === 'new' ? 'new' : c.stage === 'contacted' ? 'contacted' : 'engaged',
    } });
    contacts.push(person);
  }
  let lead = existing.leads.find(row => row.data.accountId === account.id && row.data.title === c.title);
  if (!lead) {
    const created = await crm('pipeline.quickAdd', { accountId: account.id, contactId: contacts[0].id,
      title: c.title, nextAction: c.next, followUp: c.date });
    await crm('pipeline.saveLead', { id: created.id, expectedRevision: 0, patch: {
      stage: c.stage, notes: `Fictional Embody customer workflow. Owner: ${c.owner}. ${c.notes}`,
    } });
    lead = { id: created.id };
  }
  let opportunity = opportunities.find(row => row.data.accountId === account.id && row.data.title === c.title);
  if (!opportunity) {
    opportunity = await crm('sales.opportunity.create', { data: {
      accountId: account.id, title: c.title, useCase: c.goal, ownerId: c.owner, currency: 'USD',
      nextAction: c.next, nextActionAt: `${c.date}T10:00:00+02:00`,
      evaluationGoal: c.goal, decisionContactId: contacts[0].id,
      hostingScope: c.amount ? 'One production Embody app with managed hosting and a synthetic-data evaluation environment.' : '',
      region: c.key === 'northstar' ? 'EU / Frankfurt; architecture approval pending' : c.amount ? 'EU / Frankfurt' : '',
      proposedMonthlyMinor: c.amount,
      evaluationEvidence: c.key === 'lumen' ? 'Fictional pilot: 30 synthetic returns routed to assigned review tasks; Owen accepted the demo result.' :
        c.key === 'northstar' ? 'Fictional pilot: 100 synthetic shipment exceptions triaged in 8 minutes. EU architecture acceptance is still pending.' : '',
    } });
    if (c.salesStage !== 'discovery') await crm('sales.moveStage', { id: opportunity.id, expectedStage: 'discovery', stage: c.salesStage,
      acceptedTermsReference: c.salesStage === 'won' ? 'DEMO-LUMEN-2026-014 (fictional agreement)' : '',
      lossReason: c.salesStage === 'lost' ? 'Fictional scenario: budget frozen until next quarter.' : '',
    });
  }
  links.set(c.key, { account, lead, opportunity });
  console.log(`CRM: ${c.name} / ${c.stage}`);
}

const boardName = 'Embody · Customer delivery';
const projects = await kanban('tracker.project.list', { limit: 100, offset: 0 });
let board = projects.find(row => row.data.name === boardName);
const labels = ['Northstar Logistics', 'Harbor Health', 'Lumen Retail', 'Atlas Manufacturing', 'Cedar Financial', 'Revenue blocker'].map((name, i) => ({
  id: randomUUID(), name, color: ['blue', 'purple', 'green', 'orange', 'sky', 'red'][i],
}));
if (board && !board.data.description?.includes(marker)) throw new Error('Existing board is not owned by this demo seed.');
if (!board) board = await kanban('tracker.project.create', { data: {
  name: boardName, description: `${marker}: Fictional Embody sales-to-delivery workstream. CRM owns customer context and buying decisions; this board owns execution. Main story: Northstar EU architecture review → agreement → onboarding. All records are synthetic.`,
  members, labels, background: 'blue',
} });
const boardLabels = board.data.labels;
let lists = await kanban('tracker.list.list', { filter: { projectId: board.id }, limit: 100, offset: 0 });
for (const [i, name] of ['Incoming', 'Ready', 'In progress', 'Waiting on customer', 'Done'].entries()) {
  if (!lists.some(row => row.data.name === name)) lists.push(await kanban('tracker.list.create', { data: {
    projectId: board.id, name, position: (i + 1) * 1024, color: ['gray', 'blue', 'purple', 'orange', 'green'][i],
  } }));
}
const tasks = await kanban('tracker.task.list', { filter: { projectId: board.id }, limit: 100, offset: 0 });
const work = [
  ['northstar', 'Confirm pilot success criteria', 'Done', 1, '2026-10-28', 'Customer accepted the synthetic-data pilot criteria: 100 shipment exceptions in under 10 minutes.', ['Agree success metric', 'Confirm synthetic sample set'], []],
  ['northstar', 'Run shipment exception pilot', 'Done', 1, '2026-10-28', 'Fictional pilot result: 100 exceptions triaged in 8 minutes. Sarah accepted the business outcome; EU architecture remains open.', ['Run sample workflow', 'Record result in CRM'], ['Confirm pilot success criteria']],
  ['northstar', 'Approve EU data-residency architecture', 'In progress', 2, '2026-10-30', 'Revenue blocker. Daniel needs a written review covering Frankfurt hosting, backups and subprocessors before Sarah can approve the proposal. No acceptance has been recorded.', ['Draft Frankfurt architecture', 'Review backup and subprocessor scope', 'Record Daniel’s acceptance in CRM'], ['Run shipment exception pilot']],
  ['northstar', 'Confirm proposal acceptance with Sarah', 'Waiting on customer', 0, '2026-10-30', 'Proposal is $2,400/month. Waiting for Daniel’s architecture acceptance and Sarah’s decision. Do not mark won without explicit demo acceptance.', ['Receive architecture acceptance', 'Confirm Sarah’s decision', 'Record demo terms reference'], ['Approve EU data-residency architecture']],
  ['northstar', 'Prepare onboarding handoff', 'Ready', 3, '2026-11-02', 'Prepare a kickoff brief from CRM context. Kickoff may be scheduled after agreement acceptance; Northstar is still at Proposal.', ['Summarize use case and success criteria', 'Carry over contacts and EU constraints', 'Confirm kickoff after acceptance'], ['Confirm proposal acceptance with Sarah']],
  ['northstar', 'Define first-week success dashboard', 'Incoming', 3, '2026-11-04', 'Draft the first-value checklist: exception triage volume, assignment coverage and time saved. Use synthetic examples.', ['Draft success measures', 'Review with Sarah'], ['Prepare onboarding handoff']],
  ['harbor', 'Review synthetic-data security questionnaire', 'In progress', 1, '2026-11-02', 'Marcus is reviewing the security questionnaire. Evaluation uses synthetic support requests only. Record open questions against Harbor in CRM.', ['Prepare questionnaire answers', 'Review with Marcus', 'Capture remaining questions'], []],
  ['harbor', 'Schedule support intake pilot', 'Waiting on customer', 1, '2026-11-03', 'Elena will confirm the pilot slot after Marcus’s security review. Success criterion: 50 synthetic requests routed correctly.', ['Confirm review outcome', 'Agree pilot slot', 'Prepare sample requests'], ['Review synthetic-data security questionnaire']],
  ['lumen', 'Capture agreement and sales handoff', 'Done', 0, '2026-10-28', 'Fictional agreement DEMO-LUMEN-2026-014 accepted for $1,500/month. Pilot passed. CRM is Won; customer is onboarding, not live.', ['Record buyer and demo terms', 'Assign customer success owner'], []],
  ['lumen', 'Collect sample returns CSV from Owen', 'Waiting on customer', 3, '2026-10-30', 'Owen owes the synthetic returns CSV. This is the current onboarding blocker and the best example of a post-sale follow-up.', ['Send sample column requirements', 'Receive synthetic CSV', 'Validate sample format'], ['Capture agreement and sales handoff']],
  ['lumen', 'Prepare returns workspace kickoff', 'Ready', 3, '2026-11-02', 'Alex owns kickoff. Do not claim a deployed environment or first value; wait for the CSV and customer confirmation.', ['Review CRM handoff', 'Map CSV fields', 'Confirm kickoff agenda'], ['Collect sample returns CSV from Owen']],
  ['lumen', 'Validate first agent-assisted returns workflow', 'Incoming', 1, '2026-11-05', 'After kickoff, run 30 synthetic returns end to end and record customer acceptance. No production provisioning is implied.', ['Run synthetic workflow', 'Review with Owen', 'Log first-value evidence'], ['Prepare returns workspace kickoff']],
  ['atlas', 'Prepare supplier escalation discovery', 'Ready', 0, '2026-11-03', 'Grace replied to the introduction. Collect current routing process, escalation owner and budget. Do not create an implementation commitment yet.', ['Draft discovery questions', 'Identify technical contact', 'Update CRM next step'], []],
  ['cedar', 'Qualify inbound approvals request', 'Incoming', 0, '2026-11-04', 'Theo requested a demo. Identify one approvals workflow, business owner and evaluation constraints before scoping work.', ['Read inbound context', 'Prepare qualification questions', 'Record discovery outcome'], []],
];
for (const [key, title, column, owner, due, body, checklist, dependencies] of work) {
  const fullTitle = `${customers.find(c => c.key === key).name} · ${title}`;
  if (tasks.some(row => row.data.title === fullTitle)) continue;
  const link = links.get(key);
  const done = column === 'Done';
  const blockerIds = dependencies.map(dep => {
    const record = tasks.find(row => row.data.title === `${customers.find(c => c.key === key).name} · ${dep}`);
    if (!record) throw new Error(`Missing task dependency: ${dep}`);
    return record.id;
  });
  const created = await kanban('tracker.task.create', { data: {
    projectId: board.id, listId: lists.find(row => row.data.name === column).id, title: fullTitle,
    description: `${body}\n\nCRM company: ${link.account.data.name}\nAccount ID: ${link.account.id}\nPipeline lead ID: ${link.lead.id}\nHosting opportunity ID: ${link.opportunity.id}\nOwner: ${members[owner]}\nSynthetic scenario; status is seeded for demonstration.`,
    definitionOfDone: checklist.join('; ') + '.', status: done ? 'done' : column === 'In progress' ? 'in_progress' : 'todo',
    completed: done, members: [members[owner]], due, position: (tasks.length + 1) * 1024,
    labelIds: boardLabels.filter(label => label.name === link.account.data.name || (title === 'Approve EU data-residency architecture' && label.name === 'Revenue blocker')).map(label => label.id),
    cover: title === 'Approve EU data-residency architecture' ? 'red' : null, blockerIds,
    checklists: [{ id: randomUUID(), title: 'Acceptance checklist', items: checklist.map((text, i) => ({
      id: randomUUID(), text, complete: done || (column === 'In progress' && i === 0),
    })) }],
  } });
  tasks.push(created);
  await kanban('tracker.comment.create', { data: { taskId: created.id,
    body: `Demo handoff context: ${body} CRM lead ${link.lead.id}. Read both records before updating the next step.`,
  } });
  console.log(`Kanban: ${fullTitle} / ${column}`);
}
for (const c of customers) {
  const link = links.get(c.key);
  const activities = await crm('relationships.activity.list', { filter: { accountId: link.account.id }, limit: 100, offset: 0 });
  if (activities.some(row => row.data.body.includes(`[${marker}]`))) continue;
  const related = tasks.filter(row => row.data.title.startsWith(`${c.name} ·`));
  await crm('relationships.activity.create', { data: {
    accountId: link.account.id, contactId: existing.people.find(row => row.data.accountId === link.account.id)?.id ?? null,
    leadId: link.lead.id, kind: 'note',
    body: `[${marker}] Fictional Embody demo snapshot. ${c.notes}\nOwner: ${c.owner}. Next: ${c.next}\nDelivery board: ${boardName} (${board.id}).\n${related.map(row => `${row.data.title}: ${row.id}`).join('\n') || 'No delivery work: closed-lost relationship only.'}`,
  } });
}
// The won-event creates this record asynchronously. Customize only the untouched
// generated handoff, preserving subsequent edits made in a demo.
const lumen = links.get('lumen');
let engagement;
for (let attempt = 0; attempt < 30; attempt++) {
  const engagements = await crm('success.engagement.list', { filter: { opportunityId: lumen.opportunity.id }, limit: 100, offset: 0 });
  engagement = engagements.find(row => row.data.opportunityId === lumen.opportunity.id);
  if (engagement) break;
  await new Promise(resolve => setTimeout(resolve, 100));
}
if (!engagement) throw new Error('The CRM won-event onboarding handoff has not arrived; rerun the seed.');
if (engagement.data.status === 'pending' && engagement.data.nextAction === 'Confirm technical access and schedule hosting onboarding') {
  await crm('success.engagement.update', { id: engagement.id, data: {
    status: 'blocked', blocker: 'Fictional demo: waiting for Owen’s synthetic returns CSV before kickoff.',
    nextAction: customers.find(c => c.key === 'lumen').next, nextActionAt: '2026-11-02T10:00:00+02:00',
  } });
}
// Read persisted state back through both application projections.
const verifiedCrm = await crm('pipeline.getWorkspace');
const verifiedBoard = await kanban('tracker.getWorkspace', { projectId: board.id });
for (const c of customers) {
  const link = links.get(c.key);
  if (!verifiedCrm.leads.some(row => row.id === link.lead.id)) throw new Error(`Missing persisted CRM lead: ${c.name}`);
}
if (verifiedBoard.cards.length < work.length) throw new Error('Missing persisted demo cards.');
console.log(JSON.stringify({ boardId: board.id, companies: customers.length, contacts: 8, leads: customers.length,
  hostingOpportunities: customers.length, cards: verifiedBoard.cards.length, verified: true }, null, 2));
