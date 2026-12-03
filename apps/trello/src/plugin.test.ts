import { expect, it } from 'vitest';
import { createTestHarness } from '@embody/testing';
import { renderGenUiText } from '@embody/genui/text';
import { resolveGenUiPayload } from '@embody/genui/payload';
import { createWorkspaceDocument, workspaceBindings } from './presentation.js';
import trello from './plugin.js';

it('reads boards, list filters, pages and card details through the presentation bindings', async () => {
  const boardId = 'a'.repeat(24), listId = 'b'.repeat(24);
  const cards = [0, 1].map(index => ({ id: String(index + 1).repeat(24), idBoard: boardId, idList: listId,
    name: `Launch ${index + 1}`, desc: '<script>untrusted</script>', closed: false, pos: index,
    due: null, dueComplete: false, labels: [] }));
  const harness = await createTestHarness({ plugins: [trello], tenantId: 'local', services: { 'trello.reader': {
    orgId: 'local', configured: true,
    boards: async () => [{ id: boardId, name: 'Product', closed: false }],
    lists: async () => [{ id: listId, name: 'To do', closed: false, pos: 0 }], cards: async () => cards,
  } } });
  try {
    let document = createWorkspaceDocument(await harness.call('trello.getWorkspace', { limit: 1 }));
    const invoke = async (id: string) => {
      const payload = resolveGenUiPayload(workspaceBindings(document)[id], {});
      document = createWorkspaceDocument(await harness.call('trello.getWorkspace', payload));
    };
    await invoke(`board-${boardId}`);
    await invoke(`list-${listId}`);
    expect(renderGenUiText(document)).toContain('Launch 1');
    await invoke('next-page');
    expect(renderGenUiText(document)).toContain('Launch 2');
    await invoke(`card-${cards[1]!.id}`);
    expect(renderGenUiText(document)).toContain('<script>untrusted</script>');
    await invoke('back-to-board');
    await invoke('previous-page');
    expect(renderGenUiText(document)).toContain('Launch 1');
  } finally { await harness.close(); }
});

it('shows the connection state without requesting upstream data', async () => {
  const harness = await createTestHarness({ plugins: [trello], tenantId: 'local', services: {
    'trello.reader': { orgId: 'local', configured: false },
  } });
  try {
    const document = createWorkspaceDocument(await harness.call('trello.getWorkspace', {}));
    expect(renderGenUiText(document)).toContain('Connect Trello');
    expect(workspaceBindings(document)).toEqual({});
  } finally { await harness.close(); }
});
