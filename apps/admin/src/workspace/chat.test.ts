import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import type { Principal } from '@embody/core';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';
import { toolName, type ChatModel, type ChatReply } from './chat.js';

const ws = 'ws_chat0001';
let store: GatewayStore;
let h: TestHarness;
let seen: Parameters<ChatModel>[0][] = [];
let next: Awaited<ReturnType<ChatModel>>[] = [];
const model: ChatModel = async request => { seen.push(structuredClone(request)); return next.shift()!; };

const registration = (name: string, port: number, actions: Record<string, object>, views = {}) => ({
  protocolVersion: 1 as const, appId: name, version: '1.0.0', endpoint: `http://127.0.0.1:${port}`, healthCheckUrl: `http://127.0.0.1:${port}/health`,
  manifest: { protocolVersion: 1 as const, plugins: [{ id: name, version: '1.0.0' }], entities: {}, eventSubscriptions: [], actions, views } as never,
});
const action = (extra: object = {}) => ({ generated: false, effect: 'read', inputSchema: { type: 'object', properties: {} }, ...extra });

beforeEach(async () => {
  seen = []; next = [];
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  await store.putApp({ workspaceId: ws, appId: 'app_kanban0001', activeRelease: 'rel_demo000001', state: 'ready',
    registration: registration('kanban', 18201, { 'tracker.getBoard': action({ title: 'Get board', presentation: { view: 'board' } }),
      'tracker.project.delete': action({ effect: 'destructive' }) },
    { board: { protocolVersion: 1, id: 'board', kind: 'custom', propsSchema: {}, resourceUri: 'ui://kanban/board@2.0.0', version: '2.0.0',
      callableTargets: ['tracker.getBoard'], fallback: 'text', integrity: 'sha256:x' } }) }, null);
  await store.putApp({ workspaceId: ws, appId: 'app_crm00001', activeRelease: 'rel_demo000001', state: 'ready',
    registration: registration('crm', 18202, { 'pipeline.getWorkspace': action() }) }, null);
  await store.putApp({ workspaceId: ws, appId: 'app_admin0001', activeRelease: 'rel_demo000001', state: 'ready',
    registration: registration('admin', 18203, { 'chat.reply': action(), 'access.issue': action(), 'catalog.list': action() }) }, null);
  h = await createTestHarness({ plugins: adminPlugins({ platform: { store }, chatModel: model }), tenantId: ws });
});
afterEach(async () => { await h.close(); await store.close(); });

async function as(apps: string[]) {
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: apps.map(appId => ({ workspaceId: ws, appId, role: 'app-caller' as const })),
    principal: { orgId: ws, actorId: 'person', actorType: 'human', roles: [], scopes: [...ADMIN_SCOPES] } });
  await store.putCredential(credential, null);
  return h.as({ ...credential.principal, metadata: { credentialId: credential.id } } as Principal);
}

it('offers every app the caller can call, without chat itself or token issuing', async () => {
  const person = await as(['app_kanban0001', 'app_admin0001']);
  next.push({ content: [{ type: 'text', text: 'Hi' }], stopReason: 'end_turn' });
  const reply = await person.call('chat.reply', { message: 'hello' }) as ChatReply;
  expect(reply).toMatchObject({ text: 'Hi', toolCalls: [], done: true });
  expect(seen[0]!.tools.map(t => t.name).sort()).toEqual(['admin__catalog_list', 'kanban__tracker_get_board', 'kanban__tracker_project_delete']);
  expect(toolName('crm', 'pipeline.getWorkspace')).toBe('crm__pipeline_get_workspace');
  expect(toolName('time-off', 'time-off.approve')).toBe('time-off__time_off_approve');
});

it('hands tool calls to the page, with views and effects, and continues with their results', async () => {
  const person = await as(['app_kanban0001']);
  next.push({ content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu_1', name: 'kanban__tracker_get_board', input: {} }], stopReason: 'tool_use' });
  const first = await person.call('chat.reply', { message: 'show my board' }) as ChatReply;
  expect(first.done).toBe(false);
  expect(first.toolCalls).toEqual([expect.objectContaining({ id: 'tu_1', app: 'kanban', target: 'tracker.getBoard', effect: 'read',
    view: expect.objectContaining({ resourceUri: 'ui://kanban/board@2.0.0', callable: [expect.objectContaining({ name: 'kanban__tracker_get_board' })] }) })]);

  await expect(person.call('chat.reply', { conversationId: first.conversationId, toolResults: [{ toolUseId: 'tu_other', content: '{}', isError: false }] }))
    .rejects.toThrow('do not match');
  next.push({ content: [{ type: 'text', text: 'Here is your board.' }], stopReason: 'end_turn' });
  const second = await person.call('chat.reply', { conversationId: first.conversationId,
    toolResults: [{ toolUseId: 'tu_1', content: 'x'.repeat(30_000), isError: false }] }) as ChatReply;
  expect(second).toMatchObject({ conversationId: first.conversationId, text: 'Here is your board.', done: true, title: 'show my board' });
  const sent = seen[1]!.messages.at(-1)!.content[0]!;
  expect(sent).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1' });
  expect(String(sent['content']).length).toBeLessThan(21_000);
});

it('drops disabled apps from the tool list', async () => {
  const person = await as(['app_kanban0001', 'app_crm00001']);
  const crm = (await store.snapshot(ws))!.apps.find(a => a.appId === 'app_crm00001')!;
  await store.putApp({ workspaceId: ws, appId: crm.appId, registration: crm.registration, activeRelease: crm.activeRelease, state: 'disabled' }, crm.revision);
  next.push({ content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn' });
  await person.call('chat.reply', { message: 'hi' });
  expect(seen[0]!.tools.some(t => t.app === 'crm')).toBe(false);
});
