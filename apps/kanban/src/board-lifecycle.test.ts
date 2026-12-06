import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import config from '../embody.config.js';
import { workspaceSchema } from './workspace-schema.js';

let h: TestHarness;
let owner: TestHarness;
beforeEach(async () => {
  h = await createTestHarness({ plugins: config.plugins });
  owner = h.asHuman('owner', { roles: ['owner'] });
});
afterEach(async () => { await h.close(); });

type Caller = Pick<TestHarness, 'call'>;
const call = (target: string, input: unknown = {}, as: Caller = h) => as.call(`tracker.${target}`, input) as Promise<any>;
const read = async (projectId?: string, as: Caller = h) => workspaceSchema.parse(await call('getWorkspace', projectId ? { projectId } : {}, as));
async function board(name: string) {
  const { id } = await call('createBoard', { name });
  await call('prepareBoard', { projectId: id });
  return id as string;
}
const revision = async (id: string) => (await read(id)).board!.revision;
const count = async (entity: string, filter: Record<string, unknown>) => (await call(`${entity}.list`, { filter, limit: 100 })).length as number;

/** A board with related cards, discussion, activity and preferences from two actors. */
async function populated(name: string) {
  const id = await board(name);
  const w = await read(id);
  const parent = await call('createCard', { listId: w.lists[0]!.id, title: `${name} parent` });
  const child = await call('createCard', { listId: w.lists[1]!.id, title: `${name} child` });
  await call('task.update', { id: child.id, data: { parentTaskId: parent.id, blockerIds: [parent.id] } });
  await call('addComment', { taskId: parent.id, body: 'Discussion' });
  await call('addComment', { taskId: child.id, body: 'More discussion' });
  const settings = { view: 'table' as const };
  await call('savePreferences', { projectId: id, settings });
  await call('savePreferences', { projectId: id, settings }, h.asHuman('someone-else'));
  return { id, taskIds: [parent.id as string, child.id as string] };
}

describe('deleteBoard', () => {
  it('declares itself destructive', () => {
    const [tracker] = config.plugins;
    expect((tracker!.actions as Record<string, { effect?: string }>).deleteBoard!.effect).toBe('destructive');
  });

  it('removes the board with its lists, cards, comments, activity and preferences, leaving other boards intact', async () => {
    const doomed = await populated('Doomed');
    const kept = await populated('Kept');
    const keptBefore = await read(kept.id);
    const keptComments = await count('comment', { taskId: kept.taskIds[0] });
    expect(await count('activity', { projectId: doomed.id })).toBeGreaterThan(0);

    const result = await call('deleteBoard', { id: doomed.id, expectedRevision: await revision(doomed.id) }, owner);
    expect(result).toEqual({ id: doomed.id, defaultBoardId: null });

    await expect(read(doomed.id)).rejects.toThrow('not found');
    expect(await count('list', { projectId: doomed.id })).toBe(0);
    expect(await count('task', { projectId: doomed.id })).toBe(0);
    expect(await count('activity', { projectId: doomed.id })).toBe(0);
    expect(await count('preference', { projectId: doomed.id })).toBe(0);
    for (const taskId of doomed.taskIds) {
      expect(await count('comment', { taskId })).toBe(0);
      expect(await count('activity', { taskId })).toBe(0);
    }
    const { boards: _before, ...keptBoard } = keptBefore;
    const { boards: _after, ...keptAfter } = await read(kept.id);
    expect(keptAfter).toEqual(keptBoard);
    expect(await count('comment', { taskId: kept.taskIds[0] })).toBe(keptComments);
    expect((await read()).boards.map(b => b.id)).toEqual([kept.id]);
  });

  it('deletes archived and empty boards', async () => {
    const archived = await populated('Archived');
    await call('updateBoard', { id: archived.id, expectedRevision: await revision(archived.id), patch: { archived: true } });
    await call('deleteBoard', { id: archived.id, expectedRevision: await revision(archived.id) }, owner);
    const { id: empty } = await call('createBoard', { name: 'Never prepared' });
    await call('deleteBoard', { id: empty, expectedRevision: 0 }, owner);
    expect((await read()).boards).toEqual([]);
  });

  it('rejects a stale revision without deleting anything', async () => {
    const { id } = await populated('Contested');
    const stale = await revision(id);
    await call('updateBoard', { id, expectedRevision: stale, patch: { name: 'Renamed elsewhere' } });
    const before = await read(id);
    await expect(call('deleteBoard', { id, expectedRevision: stale }, owner)).rejects.toThrow('changed');
    expect(await read(id)).toEqual(before);
  });

  it('refuses agents (including delegated MCP callers) and non-owner humans', async () => {
    const { id, taskIds } = await populated('Protected');
    const before = await read(id);
    const expectedRevision = before.board!.revision;
    const callers: Caller[] = [
      h, // default harness actor: an agent with the operator role
      h.asAgent('agent-with-owner-role', { roles: ['owner'] }),
      h.asDelegatedAgent('owner', { roles: ['owner'] }),
      h.asHuman('member', { roles: ['operator'] }),
    ];
    for (const caller of callers) {
      await expect(call('deleteBoard', { id, expectedRevision }, caller)).rejects.toThrow('human owner');
    }
    await expect(call('deleteBoard', { id, expectedRevision }, h.asHuman('owner', { roles: ['owner'], scopes: [] }))).rejects.toThrow();
    expect(await read(id)).toEqual(before);
    expect(await count('comment', { taskId: taskIds[0] })).toBe(1);
  });

  it('keeps history append-only outside a board deletion', async () => {
    const { id, taskIds } = await populated('History');
    const [comment] = await call('comment.list', { filter: { taskId: taskIds[0] } });
    const [event] = await call('activity.list', { filter: { projectId: id } });
    const [list] = (await read(id)).lists;
    await expect(call('comment.delete', { id: comment.id }, owner)).rejects.toThrow('append-only');
    await expect(call('activity.delete', { id: event.id }, owner)).rejects.toThrow('append-only');
    await expect(call('list.delete', { id: list!.id }, owner)).rejects.toThrow('Archive lists');
    const { id: other } = await call('createBoard', { name: 'Lists only' });
    await call('prepareBoard', { projectId: other });
    await expect(call('project.delete', { id: other }, owner)).rejects.toThrow('deleteBoard');
  });
});

describe('default board', () => {
  it('opens the first active board until a default is chosen, then the default', async () => {
    const ids = [await board('First'), await board('Second')];
    const fallback = (await read()).board!.id;
    const first = fallback, second = ids.find(id => id !== fallback)!;
    expect((await read()).defaultBoardId).toBeNull();

    expect(await call('setDefaultBoard', { projectId: second })).toEqual({ defaultBoardId: second });
    expect(await read()).toMatchObject({ board: { id: second }, defaultBoardId: second });
    // An explicit board id still wins over the default.
    expect(await read(first)).toMatchObject({ board: { id: first }, defaultBoardId: second });
    // Setting the same default again is harmless.
    await call('setDefaultBoard', { projectId: second });
    expect(await count('workspaceSetting', {})).toBe(1);

    await call('setDefaultBoard', { projectId: null });
    expect(await read()).toMatchObject({ board: { id: first }, defaultBoardId: null });
  });

  it('is workspace-wide and scoped to the organization', async () => {
    const first = await board('First');
    const second = await board('Second');
    await call('setDefaultBoard', { projectId: second }, h.asHuman('alice'));
    expect(await read(undefined, h.asHuman('bob'))).toMatchObject({ board: { id: second }, defaultBoardId: second });
    const foreign = h.as({ ...h.principal, orgId: 'another-org' });
    expect(await read(undefined, foreign)).toMatchObject({ board: null, defaultBoardId: null });
    await expect(call('setDefaultBoard', { projectId: first }, foreign)).rejects.toThrow('not found');
  });

  it('rejects missing and archived boards on every write path', async () => {
    const first = await board('First');
    const archived = await board('Archived');
    await call('updateBoard', { id: archived, expectedRevision: await revision(archived), patch: { archived: true } });
    await expect(call('setDefaultBoard', { projectId: crypto.randomUUID() })).rejects.toThrow('not found');
    await expect(call('setDefaultBoard', { projectId: archived })).rejects.toThrow('Reopen');
    await call('setDefaultBoard', { projectId: first });
    const [setting] = await call('workspaceSetting.list');
    await expect(call('workspaceSetting.update', { id: setting.id, data: { defaultBoardId: archived } })).rejects.toThrow('Reopen');
    await expect(call('workspaceSetting.create', { data: { defaultBoardId: null } })).rejects.toThrow('already exist');
    await expect(call('workspaceSetting.delete', { id: setting.id }, owner)).rejects.toThrow('setDefaultBoard');
    expect((await read()).defaultBoardId).toBe(first);
  });

  it('falls back to another active board while the default is archived', async () => {
    const first = await board('First');
    const second = await board('Second');
    await call('setDefaultBoard', { projectId: first });
    await call('updateBoard', { id: first, expectedRevision: await revision(first), patch: { archived: true } });
    expect((await read()).board!.id).toBe(second);
    await call('updateBoard', { id: first, expectedRevision: await revision(first), patch: { archived: false } });
    await call('setDefaultBoard', { projectId: second });
    await call('updateBoard', { id: second, expectedRevision: await revision(second), patch: { archived: true } });
    expect(await read()).toMatchObject({ board: { id: first }, defaultBoardId: second });
    await call('updateBoard', { id: second, expectedRevision: await revision(second), patch: { archived: false } });
    expect((await read()).board!.id).toBe(second);
  });

  it('is cleared when its board is deleted', async () => {
    const first = await board('First');
    const second = await board('Second');
    await call('setDefaultBoard', { projectId: second });
    expect(await call('deleteBoard', { id: second, expectedRevision: await revision(second) }, owner)).toEqual({ id: second, defaultBoardId: null });
    expect(await read()).toMatchObject({ board: { id: first }, defaultBoardId: null });

    // Deleting a different board leaves the default alone.
    const third = await board('Third');
    await call('setDefaultBoard', { projectId: third });
    expect(await call('deleteBoard', { id: first, expectedRevision: await revision(first) }, owner)).toEqual({ id: first, defaultBoardId: third });

    // The generated delete path for an empty legacy project clears it too.
    const legacy = await call('project.create', { data: { name: 'Legacy' } });
    await call('setDefaultBoard', { projectId: legacy.id });
    await call('project.delete', { id: legacy.id }, owner);
    expect(await read()).toMatchObject({ board: { id: third }, defaultBoardId: null });
  });
});
