// Disposable, loopback-only MCP Apps preview. Never opens the user's SQLite file.
import { startDragFixture } from '../browser/fixture.mjs';
const fixture = await startDragFixture();
const call = (target, input) => fixture.call(`tracker.${target}`, input);
let state = (await fixture.state()).workspace;
const projectId = state.board.id;
await call('prepareBoard', { projectId });
state = (await fixture.state()).workspace;
const labels = [
  { id: crypto.randomUUID(), name: 'Product', color: 'purple' },
  { id: crypto.randomUUID(), name: 'Priority', color: 'red' },
  { id: crypto.randomUUID(), name: 'Design', color: 'sky' },
];
await call('updateBoard', { id: projectId, expectedRevision: state.board.revision, patch: { name: 'Product launch', description: 'A shared space to shape, build and launch something great.', labels, members: ['Alex Morgan', 'Sam Taylor', 'Jordan Lee'] } });
const date = offset => { const value = new Date(); value.setDate(value.getDate() + offset); return `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`; };
const todo = state.lists.find(l => l.legacyStatus === 'todo');
const doing = state.lists.find(l => l.legacyStatus === 'in_progress');
const done = state.lists.find(l => l.legacyStatus === 'done');
const later = state.lists.find(l => l.legacyStatus === 'canceled');
await call('updateList', { id: later.id, expectedRevision: later.revision, patch: { name: 'Later' } });
const resources = await call('createList', { projectId, name: 'Resources' });
await call('moveList', { id: resources.id, expectedRevision: 0, beforeId: todo.id });
const review = await call('createList', { projectId, name: 'In review' });
await call('moveList', { id: review.id, expectedRevision: 0, beforeId: done.id });
for (const [index, card] of state.cards.entries()) await call('updateCard', { id: card.id, expectedRevision: card.revision, patch: { title: ['Shape the next release', 'Collect customer feedback'][index], description: ['Define the experience we want to create. Bring the team’s ideas together and agree on what comes next.', 'A place for notes from our latest conversations.'][index], definitionOfDone: '', labelIds: [labels[index].id], members: [['Alex Morgan'], ['Sam Taylor']][index], cover: index === 0 ? 'purple' : null, due: date(index + 2), checklists: index === 0 ? [{ id: crypto.randomUUID(), title: 'Before we begin', items: [{ id: crypto.randomUUID(), text: 'Write the project brief', complete: true }, { id: crypto.randomUUID(), text: 'Align on the scope', complete: false }, { id: crypto.randomUUID(), text: 'Set the launch date', complete: false }] }] : [] } });
const samples = [
  [resources.id, 'A home for project context', { cover: 'blue', description: 'Keep background, links and key decisions together.', labelIds: [labels[0].id] }],
  [resources.id, 'Team agreements', { description: 'How we communicate and make decisions together.' }],
  [resources.id, 'Useful links & inspiration', {}],
  [todo.id, 'Explore the onboarding journey', { labelIds: [labels[2].id], members: ['Jordan Lee'] }],
  [todo.id, 'Plan the launch announcement', { due: date(5), members: ['Sam Taylor'] }],
  [doing.id, 'Build the first prototype', { labelIds: [labels[0].id, labels[2].id], members: ['Alex Morgan', 'Jordan Lee'], due: date(1), start: date(-2) }],
  [doing.id, 'Refine the visual direction', { cover: 'sky', labelIds: [labels[2].id], description: 'Explore the small details that make the experience feel right.' }],
  [review.id, 'Review the product story', { labelIds: [labels[0].id], due: date(3) }],
  [done.id, 'Agree on the launch goals', { completed: true, members: ['Alex Morgan'], due: date(-1) }],
  [done.id, 'Bring the team together', { completed: true }],
];
for (const [listId, title, patch] of samples) {
  const { id } = await call('createCard', { listId, title });
  if (Object.keys(patch).length) await call('updateCard', { id, expectedRevision: 0, patch });
}
await call('addComment', { taskId: state.cards[0].id, body: 'The brief is ready for the team to review.' });
console.log(`Disposable Kanban preview: ${fixture.url}`);
const close = async () => { await fixture.close(); process.exit(0); };
process.once('SIGINT', close); process.once('SIGTERM', close);
