import { z } from 'zod';
// Preprocessing defaults do not populate omitted keys in generated partial updates.
export const withDefault = <S extends z.ZodType>(schema: S, value: z.output<S>) => z.preprocess(valueIn => valueIn === undefined ? value : valueIn, schema);
export const colors = ['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray'] as const;
export const colorSchema = z.enum(colors);
export const priorities = ['P0', 'P1', 'P2', 'P3'] as const;
export const prioritySchema = z.enum(priorities);
export const labelSchema = z.object({ id: z.uuid(), name: z.string().trim().max(80), color: colorSchema });
export const checklistSchema = z.object({ id: z.uuid(), title: z.string().trim().min(1).max(200), items: z.array(z.object({ id: z.uuid(), text: z.string().trim().min(1).max(1000), complete: z.boolean() })).max(100) });
export const attachmentSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200), url: z.url().max(2000).refine(url => ['https:', 'http:'].includes(new URL(url).protocol), 'Use an HTTP or HTTPS link') });
export const ruleSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(100), listId: z.uuid(), enabled: z.boolean(), action: z.enum(['complete', 'archive', 'addLabel']), labelId: z.uuid().nullable() });
export const boardFields = z.object({
  revision: withDefault(z.number().int().nonnegative(), 0),
  background: withDefault(z.enum(['purple', 'blue', 'green', 'orange', 'slate']), 'purple'),
  labels: withDefault(z.array(labelSchema).max(50), []),
  members: withDefault(z.array(z.string().trim().min(1).max(100)).max(50), []),
  archived: withDefault(z.boolean(), false),
  rules: withDefault(z.array(ruleSchema).max(20), []),
});
export const cardFields = z.object({
  listId: withDefault(z.uuid().nullable(), null), position: withDefault(z.number().finite(), 0),
  revision: withDefault(z.number().int().nonnegative(), 0),
  completed: withDefault(z.boolean(), false), archived: withDefault(z.boolean(), false),
  labelIds: withDefault(z.array(z.uuid()).max(50), []), members: withDefault(z.array(z.string().trim().min(1).max(100)).max(50), []),
  start: withDefault(z.iso.date().nullable(), null), due: withDefault(z.iso.date().nullable(), null),
  cover: withDefault(colorSchema.nullable(), null),
  checklists: withDefault(z.array(checklistSchema).max(20), []), attachments: withDefault(z.array(attachmentSchema).max(30), []),
  commentCount: withDefault(z.number().int().nonnegative(), 0),
  template: withDefault(z.boolean(), false), location: withDefault(z.string().trim().max(300), ''),
  priority: withDefault(prioritySchema.nullable(), null),
  plan: withDefault(z.string().max(20000), ''), epic: withDefault(z.string().trim().max(200), ''), sprint: withDefault(z.string().trim().max(200), ''),
});
export const listSchema = z.object({
  projectId: z.uuid(), name: z.string().trim().min(1).max(200), position: withDefault(z.number().finite(), 0),
  archived: withDefault(z.boolean(), false), color: withDefault(colorSchema.nullable(), null),
  legacyStatus: withDefault(z.enum(['todo', 'in_progress', 'done', 'canceled']).nullable(), null),
  revision: withDefault(z.number().int().nonnegative(), 0),
});
export const activitySchema = z.object({ projectId: z.uuid().optional(), occurredAt: z.string().optional(), taskId: z.uuid(), body: z.string().min(1).max(2000), authorId: z.string(), authorType: z.enum(['human','agent','system']), sequence: z.number().int().nonnegative() });
export const workspaceTaskSchema = z.object({
  id: z.uuid(), projectId: z.uuid(), title: z.string(), description: z.string(), definitionOfDone: z.string(),
  status: z.enum(['todo','in_progress','done','canceled']), cancellationReason: z.string().nullable(),
  parentTaskId: z.uuid().nullable(), blockerIds: z.array(z.uuid()),
  // Board summaries carry checklist counts instead of items; getCard returns the items.
  checklistTotal: z.number().int().nonnegative().optional(), checklistDone: z.number().int().nonnegative().optional(),
}).extend(cardFields.shape);
export const workspaceBoardSchema = z.object({ id: z.uuid(), name: z.string(), description: z.string() }).extend(boardFields.shape);
export const workspaceListSchema = z.object({ id: z.uuid() }).extend(listSchema.shape);
export const preferenceSettingsSchema = z.object({
  view: z.enum(['board','table','calendar','timeline','dashboard']).default('board'),
  starred: z.boolean().default(false), collapsed: z.array(z.uuid()).max(100).default([]), labelText: z.boolean().default(false),
  search: z.string().max(1000).default(''), labelFilter: z.string().max(100).default(''), memberFilter: z.string().max(100).default(''),
  completionFilter: z.string().max(30).default(''), dueFilter: z.string().max(30).default(''), exactMatch: z.boolean().default(false),
});
export const preferenceSchema = z.object({ projectId: z.uuid(), actorId: z.string(), settings: preferenceSettingsSchema });
// One record per organization (workspace); enforced by hooks.
export const workspaceSettingSchema = z.object({ defaultBoardId: withDefault(z.uuid().nullable(), null) });
export const workspaceSchema = z.object({
  boards: z.array(workspaceBoardSchema), boardsTruncated: z.boolean(), board: workspaceBoardSchema.nullable(),
  lists: z.array(workspaceListSchema), cards: z.array(workspaceTaskSchema), needsPreparation: z.boolean(), actorId: z.string(), preferences: preferenceSettingsSchema.nullable(),
  defaultBoardId: z.uuid().nullable().default(null),
  cardTextTrimmed: z.boolean().default(false),
});
export const cardPatchSchema = z.object({
  title: z.string().trim().min(1).max(1000), description: z.string().max(20000), definitionOfDone: z.string().trim().max(10000),
  completed: z.boolean(), archived: z.boolean(), labelIds: z.array(z.uuid()).max(50), members: z.array(z.string().trim().min(1).max(100)).max(50),
  start: z.iso.date().nullable(), due: z.iso.date().nullable(), cover: colorSchema.nullable(),
  checklists: z.array(checklistSchema).max(20), attachments: z.array(attachmentSchema).max(30), template: z.boolean(), location: z.string().trim().max(300), priority: prioritySchema.nullable(),
  blockerIds: z.array(z.uuid()).max(100), plan: z.string().max(20000), epic: z.string().trim().max(200), sprint: z.string().trim().max(200),
}).partial().strict();
export type Workspace = z.output<typeof workspaceSchema>;
export type WorkspaceCard = z.output<typeof workspaceTaskSchema>;
