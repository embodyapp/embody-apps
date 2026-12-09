import { HookVetoError, NotFoundError, z, type EntityRecord, type EntityStoreAccessor, type KernelContext, type HookHandler } from '@embody/core';
import { activitySchema, preferenceSchema, preferenceSettingsSchema, workspaceSettingSchema, boardFields, cardFields, cardPatchSchema, listSchema, workspaceSchema, workspaceTaskSchema, workspaceBoardSchema } from './workspace-schema.js';

type Card = Omit<z.output<typeof workspaceTaskSchema>, 'id'>;
type Board = z.output<typeof workspaceBoardSchema>;
type List = z.output<typeof listSchema>;
const records = (ctx: KernelContext) => ctx.entities as unknown as {
  project: EntityStoreAccessor<Omit<Board, 'id'>>; task: EntityStoreAccessor<Card>;
  preference: EntityStoreAccessor<z.output<typeof preferenceSchema>>;
  list: EntityStoreAccessor<List>; activity: EntityStoreAccessor<z.output<typeof activitySchema>>;
  comment: EntityStoreAccessor<{ taskId: string; body: string; authorId: string; authorType: string; sequence: number }>;
  workspaceSetting: EntityStoreAccessor<z.output<typeof workspaceSettingSchema>>;
};
const internalMetadata = new WeakSet<KernelContext>();
// Request contexts currently running deleteBoard, mapped to the board being deleted. Delete hooks
// that otherwise protect append-only history allow removal only for records of that board.
const boardDeletions = new WeakMap<KernelContext, string>();
export const deletingBoard = (ctx: KernelContext, projectId: unknown) => typeof projectId === 'string' && boardDeletions.get(ctx) === projectId;
const veto = (message: string): never => { throw new HookVetoError(message); };
export function requireOwner(ctx: KernelContext) {
  if (ctx.principal.actorType !== 'human' || !ctx.principal.roles.includes('owner')) veto('Deletion requires a human owner role.');
}
async function workspaceSetting(ctx: KernelContext) { return (await records(ctx).workspaceSetting.list({ limit: 1 }))[0]; }
async function findBoard(ctx: KernelContext, id: string) {
  try { return await records(ctx).project.get(id); } catch (error) { if (error instanceof NotFoundError) return undefined; throw error; }
}
async function validateDefaultBoard(ctx: KernelContext, id: string | null) {
  if (!id) return;
  const board = await findBoard(ctx, id);
  if (!board) veto('The default board was not found in this workspace.');
  if (boardFields.parse(board!.data).archived) veto('Reopen this board before making it the default.');
}
// Deletes every matching record; each delete still runs that entity's hooks.
async function drain<T>(store: EntityStoreAccessor<T>, filter: Record<string, unknown>) {
  for (;;) {
    const page = await store.list({ filter: filter as Partial<T>, limit: 100 });
    for (const row of page) await store.delete(row.id);
    if (page.length < 100) return;
  }
}
const cardData = (record: EntityRecord<Card>) => workspaceTaskSchema.parse({ id: record.id, ...record.data });
// A response over 64 KiB is refused by the framework, so the board carries only what its views need:
// a description excerpt (card icon and search). Full text, plan and definition of done come from getCard.
const EXCERPT = 300;
const summarize = (card: ReturnType<typeof cardData>) => {
  const items = card.checklists.flatMap(c => c.items);
  return { ...card, description: card.description.slice(0, EXCERPT), plan: '', definitionOfDone: '', checklists: [],
    checklistTotal: items.length, checklistDone: items.filter(i => i.complete).length };
};
const boardData = (record: EntityRecord<Omit<Board, 'id'>>) => workspaceBoardSchema.parse({ id: record.id, ...record.data });
export async function allRecords<T>(store: EntityStoreAccessor<T>, filter: Record<string, unknown>, max = 1000): Promise<EntityRecord<T>[]> {
  const rows: EntityRecord<T>[] = [];
  for (let offset = 0; offset <= max; offset += 100) {
    const page = await store.list({ filter: filter as Partial<T>, limit: 100, offset }); rows.push(...page);
    if (rows.length > max) veto(`This board exceeds the supported limit of ${max} records.`);
    if (page.length < 100) break;
  }
  return rows;
}
const ordered = <T extends { id: string; data: { position: number } }>(rows: T[]) => rows.sort((a, b) => a.data.position - b.data.position || a.id.localeCompare(b.id));
async function lists(ctx: KernelContext, projectId: string) { return ordered(await allRecords(records(ctx).list, { projectId }, 100)); }
async function cards(ctx: KernelContext, projectId: string) { return ordered((await allRecords(records(ctx).task, { projectId })).map(r => ({ ...r, data: { ...r.data, ...cardFields.parse(r.data) } }))); }
async function boardOpen(ctx: KernelContext, projectId: string) {
  const board = await records(ctx).project.get(projectId);
  if (boardFields.parse(board.data).archived) veto('Reopen this board before editing its cards or lists.');
  return board;
}
function expected(actual: number, revision: number) { if (actual !== revision) veto('This item changed. Refresh before saving your changes.'); }
async function touchList(ctx: KernelContext, id: string) { const list = await records(ctx).list.get(id); await records(ctx).list.update(id, { position: list.data.position }); }
async function activity(ctx: KernelContext, taskId: string, body: string) {
  await records(ctx).activity.create({ taskId, body, authorId: ctx.principal.actorId, authorType: ctx.principal.actorType, sequence: 0 });
}
async function rank<T extends { id: string; data: { position: number } }>(rows: T[], beforeId: string | null) {
  if (!beforeId) return (rows.at(-1)?.data.position ?? 0) + 1024;
  const i = rows.findIndex(r => r.id === beforeId);
  if (i < 0) veto('The target position changed. Refresh the board.');
  const next = rows[i]!.data.position; const previous = rows[i - 1]?.data.position ?? next - 2048;
  const value = (previous + next) / 2;
  if (value === next || value === previous) veto('Positions need rebalancing. Sort this list before moving more cards here.');
  return value;
}
const idInput = z.object({ id: z.uuid(), expectedRevision: z.number().int().nonnegative() });
const getWorkspaceInput = z.object({ projectId: z.uuid().optional() }).strict();
const createListInput = z.object({ projectId: z.uuid(), name: z.string().trim().min(1).max(200) }).strict();
const createCardInput = z.object({ listId: z.uuid(), title: z.string().trim().min(1).max(1000) }).strict();
const updateCardInput = idInput.extend({ patch: cardPatchSchema }).strict();
const moveCardInput = idInput.extend({ listId: z.uuid(), expectedListRevision: z.number().int().nonnegative(), beforeId: z.uuid().nullable() }).strict();
const updateListInput = idInput.extend({ patch: z.object({ name: z.string().trim().min(1).max(200), archived: z.boolean(), color: listSchema.shape.color }).partial().strict() }).strict();
const moveListInput = idInput.extend({ beforeId: z.uuid().nullable() }).strict();
const bulkListInput = idInput.extend({ operation: z.enum(['archiveCards', 'sortTitle', 'sortDue', 'copy', 'moveCards']), destinationListId: z.uuid().optional() }).strict();
const updateBoardInput = z.object({ id: z.uuid(), expectedRevision: z.number().int().nonnegative(), patch: z.object({ name: z.string().trim().min(1).max(200), description: z.string().max(10000), ...boardFields.omit({ revision: true }).shape }).partial().strict() }).strict();
const resultId = z.object({ id: z.uuid() });
const defaultBoardOutput = z.object({ defaultBoardId: z.uuid().nullable() });

export const workspaceEntities = {
  preference: { description: 'Non-sensitive per-actor display preferences. Writes are restricted to the owning actor; these are not private inbox records.', schema: preferenceSchema, indexes: ['projectId','actorId'] },
  list: { description: 'An ordered board column. List membership, completion and archive state are independent.', schema: listSchema, indexes: ['projectId', 'position'] },
  activity: { description: 'Append-only caller-attributed card activity; sequence and attribution are server owned.', schema: activitySchema, indexes: ['projectId', 'taskId', 'sequence', 'occurredAt'], defaultSort: { field: 'sequence' as const, direction: 'asc' as const } },
  workspaceSetting: { description: 'Workspace-wide Kanban settings, one record per organization: the board that opens first. Change it with setDefaultBoard.', schema: workspaceSettingSchema },
};
export const workspaceActions = {
  getWorkspace: {
    effect: 'read' as const,
    description: 'Read a complete board (maximum 1000 cards, 100 lists), including archived records. Cards are summaries: description is cut to 300 characters, plan and definitionOfDone are empty and checklists hold counts (checklistTotal, checklistDone) instead of items; read the full card with getCard. Returns an explicit preparation flag for legacy boards; never silently truncates a board. Board picker has a separate truncation flag.',
    input: getWorkspaceInput, output: workspaceSchema,
    handler: async ({ projectId }: z.output<typeof getWorkspaceInput>, ctx: KernelContext) => {
      const projects = await records(ctx).project.list({ limit: 100 });
      const defaultBoardId = (await workspaceSetting(ctx))?.data.defaultBoardId ?? null;
      const preferred = !projectId && defaultBoardId ? await findBoard(ctx, defaultBoardId) : undefined;
      const board = projectId ? await records(ctx).project.get(projectId)
        : (preferred && !boardFields.parse(preferred.data).archived ? preferred : undefined) ?? projects.find(p => !boardFields.parse(p.data).archived) ?? projects[0];
      const boardLists = board ? await lists(ctx, board.id) : [];
      const boardCards = board ? await cards(ctx, board.id) : [];
      return { boards: projects.map(boardData), boardsTruncated: (await records(ctx).project.list({ offset: 100, limit: 1 })).length > 0,
        board: board ? boardData(board) : null, lists: boardLists.map(l => ({ id: l.id, ...l.data })), cards: boardCards.map(record => summarize(cardData(record))), cardTextTrimmed: true,
        needsPreparation: !!board && (!boardLists.length || boardCards.some(t => !t.data.listId)), actorId: ctx.principal.actorId, defaultBoardId, preferences: board ? (await records(ctx).preference.list({ filter: { projectId: board.id, actorId: ctx.principal.actorId }, limit: 1 }))[0]?.data.settings ?? null : null };
    },
  },
  savePreferences: {
    description: 'Save the caller’s non-sensitive board display preferences. Does not change access, sharing or notification subscriptions.',
    input: z.object({ projectId: z.uuid(), settings: preferenceSettingsSchema }).strict(), output: resultId,
    handler: async ({ projectId, settings }: { projectId: string; settings: z.output<typeof preferenceSettingsSchema> }, ctx: KernelContext) => {
      await records(ctx).project.get(projectId);
      const existing = (await records(ctx).preference.list({ filter: { projectId, actorId: ctx.principal.actorId }, limit: 1 }))[0];
      if (existing) { await records(ctx).preference.update(existing.id, { settings }); return { id: existing.id }; }
      return { id: (await records(ctx).preference.create({ projectId, actorId: ctx.principal.actorId, settings })).id };
    },
  },
  prepareBoard: {
    description: 'Idempotently initialize default lists and place legacy tasks without changing their IDs, status, relationships or comments. All changes are transactional.',
    input: z.object({ projectId: z.uuid() }).strict(), output: resultId,
    handler: async ({ projectId }: { projectId: string }, ctx: KernelContext) => {
      await boardOpen(ctx, projectId); let columns = await lists(ctx, projectId);
      for (const [i, status] of (['todo', 'in_progress', 'done', 'canceled'] as const).entries()) {
        if (!columns.some(l => l.data.legacyStatus === status)) {
          await records(ctx).list.create({ projectId, name: ['To do', 'In progress', 'Done', 'Canceled'][i]!, position: (i + 1) * 1024, archived: false, color: null, legacyStatus: status, revision: 0 });
        }
      }
      columns = await lists(ctx, projectId);
      const tasks = await cards(ctx, projectId);
      for (const [i, task] of tasks.entries()) if (!task.data.listId) {
        await records(ctx).task.update(task.id, { listId: columns.find(l => l.data.legacyStatus === task.data.status)!.id, position: (i + 1) * 1024, completed: task.data.status === 'done' });
        const comments = await allRecords(records(ctx).comment, { taskId: task.id }, 10000);
        const migrated = cardData(await records(ctx).task.get(task.id));
        if (migrated.commentCount !== comments.length) {
          internalMetadata.add(ctx);
          try { await records(ctx).task.update(task.id, { commentCount: comments.length, revision: migrated.revision + 1 }); }
          finally { internalMetadata.delete(ctx); }
        }
      }
      return { id: projectId };
    },
  },
  createBoard: {
    description: 'Create an empty project board. Prepare it to create the four initial lists.', input: z.object({ name: z.string().trim().min(1).max(200) }).strict(), output: resultId,
    handler: async ({ name }: { name: string }, ctx: KernelContext) => ({ id: (await records(ctx).project.create({ name, description: '', ...boardFields.parse({}) })).id }),
  },
  copyBoard: {
    description: 'Copy active lists and card content to a fresh board, remapping internal task references. Does not inherit comments, activity, assignments, cancellation or completion. Archived records are excluded.',
    input: z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200) }).strict(), output: resultId,
    handler: async ({ id, name }: { id: string; name: string }, ctx: KernelContext) => {
      const original = boardData(await records(ctx).project.get(id));
      const { id: _id, ...data } = original;
      const board = await records(ctx).project.create({ ...data, name, revision: 0, archived: false, members: [], rules: [] });
      const listMap = new Map<string,string>(), taskMap = new Map<string,string>();
      for (const list of (await lists(ctx, id)).filter(l => !l.data.archived)) {
        const copy = await records(ctx).list.create({ ...list.data, projectId: board.id, revision: 0 }); listMap.set(list.id, copy.id);
      }
      const source = (await cards(ctx,id)).filter(t => !t.data.archived && !!t.data.listId && listMap.has(t.data.listId));
      for (const task of source) {
        const copy = await records(ctx).task.create({ ...task.data, projectId: board.id, listId: listMap.get(task.data.listId!)!, parentTaskId: null, blockerIds: [], members: [], completed: false, commentCount: 0, revision: 0, status: 'todo', cancellationReason: null }); taskMap.set(task.id,copy.id);
      }
      for (const task of source) {
        const parentTaskId = task.data.parentTaskId ? taskMap.get(task.data.parentTaskId) ?? null : null;
        const blockerIds = task.data.blockerIds.flatMap(id => taskMap.has(id) ? [taskMap.get(id)!] : []);
        if (parentTaskId || blockerIds.length) await records(ctx).task.update(taskMap.get(task.id)!, { parentTaskId, blockerIds });
      }
      const rules = original.rules.filter(r => listMap.has(r.listId)).map(r => ({ ...r, listId: listMap.get(r.listId)! }));
      if (rules.length) await records(ctx).project.update(board.id,{rules});
      return { id: board.id };
    },
  },
  setDefaultBoard: {
    description: 'Choose the board that opens first for everyone in this workspace when no board is requested, or clear the choice with null. Archived boards cannot be the default.',
    idempotent: true,
    input: z.object({ projectId: z.uuid().nullable() }).strict(), output: defaultBoardOutput,
    handler: async ({ projectId }: { projectId: string | null }, ctx: KernelContext) => {
      const existing = await workspaceSetting(ctx);
      if (existing) await records(ctx).workspaceSetting.update(existing.id, { defaultBoardId: projectId });
      else await records(ctx).workspaceSetting.create({ defaultBoardId: projectId });
      return { defaultBoardId: projectId };
    },
  },
  deleteBoard: {
    effect: 'destructive' as const,
    description: 'Permanently delete a board with all of its lists, cards, comments, activity and display preferences in one transaction, using its last-read revision. Requires a human owner; agents are refused. Clears the workspace default if it pointed here. Archive the board instead to keep its history.',
    input: idInput.strict(), output: resultId.extend(defaultBoardOutput.shape),
    handler: async ({ id, expectedRevision }: z.output<typeof idInput>, ctx: KernelContext) => {
      requireOwner(ctx);
      const board = await records(ctx).project.get(id); expected(boardFields.parse(board.data).revision, expectedRevision);
      boardDeletions.set(ctx, id);
      try {
        const tasks = await allRecords(records(ctx).task, { projectId: id });
        for (const task of tasks) { await drain(records(ctx).comment, { taskId: task.id }); await drain(records(ctx).activity, { taskId: task.id }); }
        await drain(records(ctx).activity, { projectId: id });
        for (const task of tasks) await records(ctx).task.delete(task.id);
        await drain(records(ctx).list, { projectId: id });
        await drain(records(ctx).preference, { projectId: id });
        await records(ctx).project.delete(id);
      } finally { boardDeletions.delete(ctx); }
      return { id, defaultBoardId: (await workspaceSetting(ctx))?.data.defaultBoardId ?? null };
    },
  },
  updateBoard: {
    description: 'Edit board title, background, label definitions, assignment roster or archive state. Roster is for assignment, not authorization or sharing.', input: updateBoardInput, output: resultId,
    handler: async ({ id, patch, expectedRevision }: z.output<typeof updateBoardInput>, ctx: KernelContext) => { const current = await records(ctx).project.get(id); expected(boardFields.parse(current.data).revision, expectedRevision); await records(ctx).project.update(id, patch); return { id }; },
  },
  createList: {
    description: 'Append an editable list to a board.', input: createListInput, output: resultId,
    handler: async ({ projectId, name }: z.output<typeof createListInput>, ctx: KernelContext) => {
      await boardOpen(ctx, projectId); const rows = await lists(ctx, projectId);
      return { id: (await records(ctx).list.create({ ...listSchema.parse({ projectId, name }), position: await rank(rows, null) })).id };
    },
  },
  updateList: {
    description: 'Rename, color, archive or restore a list using its last-read revision. Archiving preserves all cards.', input: updateListInput, output: resultId,
    handler: async ({ id, patch, expectedRevision }: z.output<typeof updateListInput>, ctx: KernelContext) => {
      const current = await records(ctx).list.get(id); expected(current.data.revision, expectedRevision);
      await boardOpen(ctx, current.data.projectId); await records(ctx).list.update(id, patch); return { id };
    },
  },
  moveList: {
    description: 'Reorder a list before an anchor, or append it with beforeId null.', input: moveListInput, output: resultId,
    handler: async ({ id, beforeId, expectedRevision }: z.output<typeof moveListInput>, ctx: KernelContext) => {
      const current = await records(ctx).list.get(id); expected(current.data.revision, expectedRevision); await boardOpen(ctx, current.data.projectId);
      if (beforeId === id) return { id };
      const rows = (await lists(ctx, current.data.projectId)).filter(l => l.id !== id && !l.data.archived);
      await records(ctx).list.update(id, { position: await rank(rows, beforeId) }); return { id };
    },
  },
  createCard: {
    description: 'Append a title-only card to a list without imposing a definition of done or completing it.', input: createCardInput, output: resultId,
    handler: async ({ listId, title }: z.output<typeof createCardInput>, ctx: KernelContext) => {
      const list = await records(ctx).list.get(listId); await boardOpen(ctx, list.data.projectId);
      if (list.data.archived) veto('Restore this list before adding cards.');
      const rows = (await cards(ctx, list.data.projectId)).filter(t => t.data.listId === listId);
      const task = await records(ctx).task.create({ ...workspaceTaskSchema.omit({ id: true }).parse({ projectId: list.data.projectId, title, description: '', definitionOfDone: '', status: 'todo', cancellationReason: null, parentTaskId: null, blockerIds: [], listId }), position: await rank(rows, null) });
      return { id: task.id };
    },
  },
  createCards: {
    description: 'Atomically append up to 50 title-only cards from a pasted list. Any failure rolls back the entire paste.',
    input: z.object({ listId: z.uuid(), titles: z.array(z.string().trim().min(1).max(1000)).min(1).max(50) }).strict(), output: z.object({ ids: z.array(z.uuid()) }),
    handler: async ({ listId, titles }: { listId: string; titles: string[] }, ctx: KernelContext) => {
      const list = await records(ctx).list.get(listId); await boardOpen(ctx, list.data.projectId);
      if (list.data.archived) veto('Restore this list before adding cards.');
      const rows = (await cards(ctx, list.data.projectId)).filter(t => t.data.listId === listId);
      const start = await rank(rows, null); const ids: string[] = [];
      for (const [i, title] of titles.entries()) {
        const row = await records(ctx).task.create({ ...workspaceTaskSchema.omit({ id: true }).parse({ projectId: list.data.projectId, listId, title, description: '', definitionOfDone: '', status: 'todo', cancellationReason: null, parentTaskId: null, blockerIds: [] }), position: start + i * 1024 });
        ids.push(row.id);
      }
      return { ids };
    },
  },
  updateCard: {
    description: 'Edit card content with a last-read revision. Completion is independent of its list. Reopening a canceled task retains cancellation history.', input: updateCardInput, output: resultId,
    handler: async ({ id, patch, expectedRevision }: z.output<typeof updateCardInput>, ctx: KernelContext) => {
      const task = cardData(await records(ctx).task.get(id)); expected(task.revision, expectedRevision); await boardOpen(ctx, task.projectId);
      await records(ctx).task.update(id, { ...patch, ...(patch.completed === undefined ? {} : { status: patch.completed ? 'done' as const : 'todo' as const, cancellationReason: null }) }); return { id };
    },
  },
  moveCard: {
    description: 'Atomically move/reorder a card in its current board, preserving completion and content. Supply card and destination list revisions and a current beforeId anchor. Cross-board moves require a separate dependency migration policy.',
    input: moveCardInput, output: resultId,
    handler: async ({ id, listId, beforeId, expectedRevision, expectedListRevision }: z.output<typeof moveCardInput>, ctx: KernelContext) => {
      const task = cardData(await records(ctx).task.get(id)); expected(task.revision, expectedRevision);
      const destination = await records(ctx).list.get(listId); expected(destination.data.revision, expectedListRevision);
      if (destination.data.projectId !== task.projectId) veto('Cards must stay in the same board; copy the card instead.');
      if (destination.data.archived || task.archived) veto('Restore archived items before moving them.');
      await boardOpen(ctx, task.projectId);
      if (beforeId === id) return { id };
      const rows = (await cards(ctx, task.projectId)).filter(t => t.id !== id && t.data.listId === listId && !t.data.archived);
      await records(ctx).task.update(id, { listId, position: await rank(rows, beforeId) }); return { id };
    },
  },
  copyCard: {
    description: 'Copy card content/checklists to another list, with new identity and no inherited discussion, dependencies, cancellation or completion. Also instantiates templates.',
    input: z.object({ id: z.uuid(), listId: z.uuid(), title: z.string().trim().min(1).max(1000) }).strict(), output: resultId,
    handler: async ({ id, listId, title }: { id: string; listId: string; title: string }, ctx: KernelContext) => {
      const task = cardData(await records(ctx).task.get(id)); const destination = await records(ctx).list.get(listId); await boardOpen(ctx, destination.data.projectId);
      if (destination.data.archived) veto('Restore this list before copying cards.');
      const { id: _id, ...data } = task;
      const rows = (await cards(ctx, destination.data.projectId)).filter(t => t.data.listId === listId);
      const copy = await records(ctx).task.create({ ...data, projectId: destination.data.projectId, listId, title, position: await rank(rows, null), parentTaskId: null, blockerIds: [], completed: false, archived: false, commentCount: 0, status: 'todo', cancellationReason: null, revision: 0, template: false, ...(task.projectId !== destination.data.projectId ? { labelIds: [], members: [] } : {}) });
      return { id: copy.id };
    },
  },
  bulkList: {
    description: 'Atomically archive, sort, move all active cards, or copy a list. Uses its last-read revision. Copy preserves content, not history or completion.', input: bulkListInput, output: resultId,
    handler: async ({ id, expectedRevision, operation, destinationListId }: z.output<typeof bulkListInput>, ctx: KernelContext) => {
      const list = await records(ctx).list.get(id); expected(list.data.revision, expectedRevision); await boardOpen(ctx, list.data.projectId);
      const tasks = (await cards(ctx, list.data.projectId)).filter(t => t.data.listId === id && !t.data.archived);
      let target = id;
      if (operation === 'copy') target = (await records(ctx).list.create({ ...list.data, name: `${list.data.name} (copy)`, legacyStatus: null, archived: false, revision: 0, position: await rank(await lists(ctx, list.data.projectId), null) })).id;
      if (operation === 'moveCards') {
        if (!destinationListId || destinationListId === id) veto('Choose a different destination list.');
        const dest = await records(ctx).list.get(destinationListId!);
        if (dest.data.projectId !== list.data.projectId || dest.data.archived) veto('Choose an active list in this board.');
        target = dest.id;
      }
      if (operation === 'sortTitle') tasks.sort((a,b) => a.data.title.localeCompare(b.data.title) || a.id.localeCompare(b.id));
      if (operation === 'sortDue') tasks.sort((a,b) => (a.data.due ?? '9999').localeCompare(b.data.due ?? '9999') || a.id.localeCompare(b.id));
      const existing = operation === 'moveCards' ? (await cards(ctx, list.data.projectId)).filter(t => t.data.listId === target) : [];
      const start = existing.at(-1)?.data.position ?? 0;
      for (const [i, task] of tasks.entries()) {
        if (operation === 'copy') await records(ctx).task.create({ ...task.data, listId: target, position: (i + 1) * 1024, parentTaskId: null, blockerIds: [], revision: 0, archived: false, completed: false, commentCount: 0, status: 'todo', cancellationReason: null });
        else await records(ctx).task.update(task.id, operation === 'archiveCards' ? { archived: true } : { listId: target, position: start + (i + 1) * 1024 });
      }
      await touchList(ctx, id); return { id: target };
    },
  },
  bulkCards: {
    description: 'Atomically move, copy or archive up to 20 selected cards in one board using their last-read revisions. Selection order is preserved.',
    input: z.object({ cards: z.array(z.object({ id: z.uuid(), expectedRevision: z.number().int().nonnegative() })).min(1).max(20), operation: z.enum(['move','copy','archive']), listId: z.uuid().optional(), expectedListRevision: z.number().int().nonnegative().optional(), beforeId: z.uuid().nullable().default(null) }).strict(),
    output: z.object({ ids: z.array(z.uuid()) }),
    handler: async (input: { cards: { id: string; expectedRevision: number }[]; operation: 'move'|'copy'|'archive'; listId?: string; expectedListRevision?: number; beforeId: string|null }, ctx: KernelContext) => {
      if (new Set(input.cards.map(c => c.id)).size !== input.cards.length) veto('Selection contains duplicate cards.');
      const selected = await records(ctx).task.getMany(input.cards.map(c => c.id));
      const projectId = selected[0]!.data.projectId; await boardOpen(ctx, projectId);
      selected.forEach((record, i) => { expected(cardData(record).revision, input.cards[i]!.expectedRevision); if (record.data.projectId !== projectId) veto('Select cards from one board.'); });
      let destination: EntityRecord<List> | undefined;
      let orderedRows: Awaited<ReturnType<typeof cards>> = [];
      if (input.operation !== 'archive') {
        if (!input.listId || input.expectedListRevision === undefined) veto('Choose a destination list and its current revision.');
        destination = await records(ctx).list.get(input.listId!); expected(destination.data.revision, input.expectedListRevision!);
        if (destination.data.projectId !== projectId || destination.data.archived) veto('Choose an active list in the same board.');
        orderedRows = (await cards(ctx, projectId)).filter(c => c.data.listId === input.listId && !c.data.archived && (input.operation === 'copy' || !selected.some(s => s.id === c.id)));
      }
      const ids: string[] = [];
      for (const record of selected) {
        const task = cardData(record);
        if (input.operation === 'archive') { await records(ctx).task.update(record.id, { archived: true }); ids.push(record.id); continue; }
        if (task.archived) veto('Restore archived cards before moving or copying them.');
        const position = await rank(orderedRows, input.beforeId);
        if (input.operation === 'move') { const updated = await records(ctx).task.update(record.id, { listId: destination!.id, position }); ids.push(updated.id); orderedRows.push({ ...updated, data: { ...updated.data, position } }); }
        else { const { id: _id, ...data } = task; const copy = await records(ctx).task.create({ ...data, listId: destination!.id, position, revision: 0, completed: false, archived: false, commentCount: 0, status: 'todo', cancellationReason: null, parentTaskId: null, blockerIds: [], template: false }); ids.push(copy.id); orderedRows.push(copy); }
        ordered(orderedRows);
      }
      return { ids };
    },
  },
  getBoardActivity: {
    effect: 'read' as const,
    description: 'Read a chronological page of attributed card activity for one board.',
    input: z.object({ projectId: z.uuid(), offset: z.number().int().nonnegative().default(0) }).strict(),
    output: z.object({ items: z.array(z.object({ id: z.uuid(), taskId: z.uuid(), body: z.string(), authorId: z.string(), createdAt: z.string() })), nextOffset: z.number().nullable() }),
    handler: async ({ projectId, offset }: { projectId: string; offset: number }, ctx: KernelContext) => {
      await records(ctx).project.get(projectId);
      const rows = await records(ctx).activity.list({ filter: { projectId }, sort: { field: 'occurredAt', direction: 'desc' }, limit: 50, offset });
      return { items: rows.map(r => ({ id: r.id, ...r.data, createdAt: r.createdAt })), nextOffset: (await records(ctx).activity.list({ filter: { projectId }, offset: offset + rows.length, limit: 1 })).length ? offset + rows.length : null };
    },
  },
  getCard: {
    effect: 'read' as const,
    description: 'Read a full card with a bounded page of comments and activity. Each stream is independently paginated.',
    input: z.object({ id: z.uuid(), commentsOffset: z.number().int().nonnegative().default(0), activityOffset: z.number().int().nonnegative().default(0) }).strict(),
    output: z.object({ card: workspaceTaskSchema, comments: z.array(z.object({ id: z.uuid(), body: z.string(), authorId: z.string(), authorType: z.string(), sequence: z.number(), createdAt: z.string() })), activity: z.array(z.object({ id: z.uuid(), body: z.string(), authorId: z.string(), createdAt: z.string() })), nextCommentsOffset: z.number().nullable(), nextActivityOffset: z.number().nullable() }),
    handler: async ({ id, commentsOffset, activityOffset }: { id: string; commentsOffset: number; activityOffset: number }, ctx: KernelContext) => {
      const card = cardData(await records(ctx).task.get(id));
      const comments = await records(ctx).comment.list({ filter: { taskId: id }, offset: commentsOffset, limit: 50 });
      const events = await records(ctx).activity.list({ filter: { taskId: id }, offset: activityOffset, limit: 50 });
      return { card, comments: comments.map(r => ({ id: r.id, ...r.data, createdAt: r.createdAt })), activity: events.map(r => ({ id: r.id, ...r.data, createdAt: r.createdAt })),
        nextCommentsOffset: (await records(ctx).comment.list({ filter: { taskId: id }, offset: commentsOffset + comments.length, limit: 1 })).length ? commentsOffset + comments.length : null,
        nextActivityOffset: (await records(ctx).activity.list({ filter: { taskId: id }, offset: activityOffset + events.length, limit: 1 })).length ? activityOffset + events.length : null };
    },
  },
};

const cardPayload = z.object({ data: z.record(z.string(), z.unknown()) });
const cardUpdate = z.object({ current: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }), patch: z.record(z.string(), z.unknown()) });
export const workspaceHooks: Record<string, HookHandler> = {
  'tracker.preference.beforeCreate': async (payload, ctx) => {
    const { data } = z.object({ data: preferenceSchema }).parse(payload); await records(ctx).project.get(data.projectId);
    if ((await records(ctx).preference.list({ filter: { projectId: data.projectId, actorId: ctx.principal.actorId }, limit: 1 })).length) veto('Preferences already exist for this actor and board.');
    Object.assign((payload as { data: object }).data, { actorId: ctx.principal.actorId });
  },
  'tracker.preference.beforeUpdate': async (payload, ctx) => {
    const { current, patch } = cardUpdate.parse(payload);
    if (current.data.actorId !== ctx.principal.actorId || ('actorId' in patch && patch.actorId !== current.data.actorId) || ('projectId' in patch && patch.projectId !== current.data.projectId)) veto('Only the owning actor may edit these preferences.');
  },
  'tracker.preference.beforeDelete': (payload, ctx) => { const { current } = z.object({ current: z.object({ data: preferenceSchema }) }).parse(payload); if (current.data.actorId !== ctx.principal.actorId && !deletingBoard(ctx, current.data.projectId)) veto('Only the owning actor may delete these preferences.'); },
  'tracker.list.beforeCreate': async (payload, ctx) => {
    const { data } = cardPayload.parse(payload); const list = listSchema.parse(data); await boardOpen(ctx, list.projectId);
    if ((await lists(ctx, list.projectId)).length >= 100) veto('A board supports at most 100 lists.');
    if (list.legacyStatus && (await lists(ctx, list.projectId)).some(l => l.data.legacyStatus === list.legacyStatus)) veto('A default status list already exists.');
    Object.assign(data, { revision: 0 }); Object.assign((payload as { data: unknown }).data as object, data);
  },
  'tracker.list.beforeUpdate': async (payload, ctx) => {
    const { current, patch } = cardUpdate.parse(payload); const merged = listSchema.parse({ ...current.data, ...patch });
    if (merged.projectId !== current.data.projectId || merged.legacyStatus !== current.data.legacyStatus) veto('List board and legacy mapping are immutable.');
    await boardOpen(ctx, merged.projectId);
    if ('revision' in patch && !internalMetadata.has(ctx)) veto('List revisions are server owned.');
  },
  'tracker.list.afterUpdate': async (payload, ctx) => {
    if (internalMetadata.has(ctx)) return;
    const { current, updated } = z.object({ current: z.object({ id: z.uuid(), data: listSchema }), updated: z.object({ id: z.uuid(), data: listSchema }) }).parse(payload);
    const revision = current.data.revision + 1;
    internalMetadata.add(ctx);
    try { await records(ctx).list.update(updated.id, { revision }); }
    finally { internalMetadata.delete(ctx); }
    Object.assign((payload as { updated: { data: object } }).updated.data, { revision });
  },
  'tracker.list.beforeDelete': (payload, ctx) => { const { current } = z.object({ current: z.object({ data: listSchema }) }).parse(payload); if (!deletingBoard(ctx, current.data.projectId)) veto('Archive lists instead of deleting them.'); },
  'tracker.activity.beforeCreate': async (payload, ctx) => {
    const { data } = z.object({ data: activitySchema }).parse(payload); const task = await records(ctx).task.get(data.taskId);
    const previous = await records(ctx).activity.list({ filter: { taskId: data.taskId }, sort: { field: 'sequence', direction: 'desc' }, limit: 1 });
    Object.assign((payload as { data: object }).data, { authorId: ctx.principal.actorId, authorType: ctx.principal.actorType, sequence: (previous[0]?.data.sequence ?? 0) + 1, projectId: task.data.projectId, occurredAt: new Date().toISOString() });
  },
  'tracker.activity.beforeUpdate': () => veto('Activity is append-only.'),
  'tracker.activity.beforeDelete': async (payload, ctx) => {
    const { current } = z.object({ current: z.object({ data: activitySchema }) }).parse(payload);
    if (!boardDeletions.has(ctx)) veto('Activity is append-only.');
    const projectId = current.data.projectId ?? (await findBoardOfTask(ctx, current.data.taskId));
    if (!deletingBoard(ctx, projectId)) veto('Activity is append-only.');
  },
  'tracker.workspaceSetting.beforeCreate': async (payload, ctx) => {
    const { data } = z.object({ data: workspaceSettingSchema }).parse(payload);
    if (await workspaceSetting(ctx)) veto('Workspace settings already exist; update them instead.');
    await validateDefaultBoard(ctx, data.defaultBoardId);
  },
  'tracker.workspaceSetting.beforeUpdate': async (payload, ctx) => {
    const { current, patch } = cardUpdate.parse(payload);
    await validateDefaultBoard(ctx, workspaceSettingSchema.parse({ ...current.data, ...patch }).defaultBoardId);
  },
  'tracker.workspaceSetting.beforeDelete': () => veto('Clear the default board with setDefaultBoard instead of deleting workspace settings.'),
  // Every board deletion path (deleteBoard or the generated project.delete) clears a dangling default.
  'tracker.project.afterDelete': async (payload, ctx) => {
    const { deleted } = z.object({ deleted: z.object({ id: z.uuid() }) }).parse(payload);
    const setting = await workspaceSetting(ctx);
    if (setting?.data.defaultBoardId === deleted.id) await records(ctx).workspaceSetting.update(setting.id, { defaultBoardId: null });
  },
};
async function findBoardOfTask(ctx: KernelContext, taskId: string) {
  try { return (await records(ctx).task.get(taskId)).data.projectId; } catch (error) { if (error instanceof NotFoundError) return undefined; throw error; }
}
export async function validateCardFields(data: Card, ctx: KernelContext) {
  const extra = cardFields.parse(data);
  const board = await records(ctx).project.get(data.projectId);
  if (extra.start && extra.due && extra.start > extra.due) veto('Start date must be on or before the due date.');
  if (new Set(extra.labelIds).size !== extra.labelIds.length || new Set(extra.members).size !== extra.members.length) veto('Duplicate labels or members are not allowed.');
  const labels = boardFields.parse(board.data).labels;
  if (extra.labelIds.some(id => !labels.some(label => label.id === id))) veto('Labels must belong to this board.');
  const roster = boardFields.parse(board.data).members;
  if (extra.members.some(member => !roster.includes(member))) veto('Assigned members must belong to the board roster.');
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!unique(extra.checklists.map(c => c.id)) || !unique(extra.checklists.flatMap(c => c.items.map(i => i.id))) || !unique(extra.attachments.map(a => a.id))) veto('Checklist, item and attachment IDs must be unique.');
  if (extra.listId) {
    const list = await records(ctx).list.get(extra.listId);
    if (list.data.projectId !== data.projectId) veto('List must belong to the same board.');
  }
}
export async function beforeCardCreate(payload: unknown, ctx: KernelContext) {
  const { data } = cardPayload.parse(payload);
  await boardOpen(ctx, String(data.projectId));
  Object.assign((payload as { data: object }).data, { revision: 0, commentCount: 0, completed: data.status === 'done' });
  const columns = await lists(ctx, String(data.projectId));
  if (!data.listId && columns.length) {
    const list = columns.find(l => l.data.legacyStatus === data.status && !l.data.archived) ?? columns.find(l => !l.data.archived);
    if (list) {
      const rows = (await cards(ctx, String(data.projectId))).filter(t => t.data.listId === list.id);
      Object.assign((payload as { data: object }).data, { listId: list.id, position: await rank(rows, null) });
    }
  }
  const merged = (payload as { data: Card }).data;
  if (merged.listId) {
    await boardOpen(ctx, merged.projectId);
    if ((await records(ctx).list.get(merged.listId)).data.archived) veto('Restore the destination list before adding cards.');
  }
}
export async function beforeCardUpdate(payload: unknown, ctx: KernelContext) {
  const { current, patch } = cardUpdate.parse(payload);
  await boardOpen(ctx, String(current.data.projectId));
  if (('revision' in patch || 'commentCount' in patch) && !internalMetadata.has(ctx)) veto('Card revisions and comment counts are server owned.');
  if (!('status' in patch) && 'completed' in patch && patch.completed !== (current.data.status === 'done')) veto('Use updateCard to change completion and preserve status history.');
  if (patch.listId && patch.listId !== current.data.listId) {
    await boardOpen(ctx, String(current.data.projectId));
    if ((await records(ctx).list.get(String(patch.listId))).data.archived) veto('Restore the destination list before moving cards.');
  }
}
export async function afterCardCreate(payload: unknown, ctx: KernelContext) {
  const { record } = z.object({ record: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }) }).parse(payload);
  await activity(ctx, record.id, 'Created this card');
  if (record.data.listId) await touchList(ctx, String(record.data.listId));
}
export async function afterCardUpdate(payload: unknown, ctx: KernelContext) {
  if (internalMetadata.has(ctx)) return;
  const { current, updated } = z.object({ current: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }), updated: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }) }).parse(payload);
  const revision = Number(current.data.revision ?? 0) + 1;
  const completed = updated.data.status === 'done';
  internalMetadata.add(ctx);
  try { await records(ctx).task.update(updated.id, { revision, completed }); }
  finally { internalMetadata.delete(ctx); }
  Object.assign((payload as { updated: { data: object } }).updated.data, { revision, completed });
  Object.assign(updated.data, { revision, completed });
  const changed = Object.keys(updated.data).filter(key => key !== 'revision' && JSON.stringify(updated.data[key]) !== JSON.stringify(current.data[key]));
  if (changed.length) {
    const body = changed.includes('listId') ? `Moved this card to ${(await records(ctx).list.get(String(updated.data.listId))).data.name}` : changed.includes('archived') ? (updated.data.archived ? 'Archived this card' : 'Restored this card') : changed.includes('completed') ? (updated.data.completed ? 'Marked this card complete' : 'Marked this card incomplete') : `Updated ${changed.filter(k => k !== 'position').join(', ') || 'card order'}`;
    await activity(ctx, current.id, body);
    for (const id of new Set([current.data.listId, updated.data.listId])) if (id) await touchList(ctx, String(id));
    if (changed.includes('listId')) {
      const board = boardFields.parse((await records(ctx).project.get(String(updated.data.projectId))).data);
      for (const rule of board.rules.filter(r => r.enabled && r.listId === updated.data.listId)) {
        const task = cardData(await records(ctx).task.get(updated.id));
        if (rule.action === 'complete' && !task.completed) await records(ctx).task.update(task.id, { status: 'done', cancellationReason: null });
        if (rule.action === 'archive' && !task.archived) await records(ctx).task.update(task.id, { archived: true });
        if (rule.action === 'addLabel' && rule.labelId && !task.labelIds.includes(rule.labelId)) await records(ctx).task.update(task.id, { labelIds: [...task.labelIds, rule.labelId] });
        await activity(ctx, updated.id, `Automation “${rule.name}”: ${rule.action}`);
      }
    }
  }
}

export async function validateBoardUpdate(payload: unknown, ctx: KernelContext) {
  const { current, patch } = cardUpdate.parse(payload);
  if ('revision' in patch) { if (!internalMetadata.has(ctx)) veto('Board revisions are server owned.'); else return; }
  const merged = boardFields.parse({ ...current.data, ...patch });
  if (new Set(merged.labels.map(l => l.id)).size !== merged.labels.length) veto('Board labels must have unique IDs.');
  if (new Set(merged.members).size !== merged.members.length) veto('The assignment roster must contain unique members.');
  const columns = await lists(ctx, current.id);
  for (const rule of merged.rules) {
    if (!columns.some(l => l.id === rule.listId)) veto('Automation lists must belong to this board.');
    if (rule.action === 'addLabel' && !merged.labels.some(l => l.id === rule.labelId)) veto('Choose a board label for this automation.');
  }
  const tasks = await cards(ctx, current.id);
  if (tasks.some(c => c.data.labelIds.some(id => !merged.labels.some(l => l.id === id)))) veto('Remove labels from cards before deleting their board definitions.');
  if (tasks.some(c => c.data.members.some(member => !merged.members.includes(member)))) veto('Unassign members from cards before removing them from the roster.');
}

export async function beforeBoardCreate(payload: unknown) {
  const { data } = cardPayload.parse(payload); const fields = boardFields.parse(data);
  if (fields.rules.length) veto('Create lists before adding automation rules.');
  if (new Set(fields.labels.map(l => l.id)).size !== fields.labels.length || new Set(fields.members).size !== fields.members.length) veto('Board labels and assignment members must be unique.');
  Object.assign((payload as { data: object }).data, { revision: 0 });
}
export async function afterBoardUpdate(payload: unknown, ctx: KernelContext) {
  if (internalMetadata.has(ctx)) return;
  const { current, updated } = z.object({ current: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }), updated: z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }) }).parse(payload);
  const revision = Number(current.data.revision ?? 0) + 1;
  internalMetadata.add(ctx);
  try { await records(ctx).project.update(updated.id, { revision }); }
  finally { internalMetadata.delete(ctx); }
  Object.assign((payload as { updated: { data: object } }).updated.data, { revision });
}

export async function afterCommentCreate(payload: unknown, ctx: KernelContext) {
  const { record } = z.object({ record: z.object({ data: z.object({ taskId: z.uuid() }) }) }).parse(payload);
  const task = cardData(await records(ctx).task.get(record.data.taskId));
  internalMetadata.add(ctx);
  try { await records(ctx).task.update(task.id, { commentCount: task.commentCount + 1, revision: task.revision + 1 }); }
  finally { internalMetadata.delete(ctx); }
}
