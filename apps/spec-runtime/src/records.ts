import type { StorageConnection, StorageTransaction } from '@embody/storage';
import { z } from 'zod';
import type { RecordMigration, RecordStats } from './versions.js';

/**
 * Publishing's access to a running release's records: counts for a change plan or a rollback
 * check, and a version's data migration. Runs on the release's own storage connection (in process
 * locally, `POST /embody/records` on a server), never through the app's public actions.
 */
export const RecordsRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stats'), workspaceId: z.string().min(1).max(64) }),
  z.object({ kind: z.literal('migrate'), workspaceId: z.string().min(1).max(64),
    remap: z.array(z.object({ field: z.string().max(60), from: z.string().max(200), to: z.string().max(200) })).max(100),
    clear: z.array(z.string().max(60)).max(100) }),
]);
export type RecordsRequest = z.output<typeof RecordsRequestSchema>;
export type RecordsResult = { stats: RecordStats } | { updated: number };
export const RECORDS_PATH = '/embody/records';
/** Audience of the tokens publishing sends to `RECORDS_PATH`; app callers' tokens can't be used there. */
export const recordsAudience = (appId: string) => `${appId}#records`;

const PAGE = 100;
async function each(tx: StorageTransaction, entityType: string, visit: (record: { id: string; updatedAt: string; data: Record<string, unknown> }) => Promise<void>) {
  for (let offset = 0; ; offset += PAGE) {
    const page = await tx.entities.list<Record<string, unknown>>(tx.orgId, entityType, { limit: PAGE, offset });
    for (const record of page) await visit(record as never);
    if (page.length < PAGE) return;
  }
}

/** How many records there are, how many fill each field, and how many hold each value. */
export async function recordStats(storage: StorageConnection, workspaceId: string, entityType: string): Promise<RecordStats> {
  return storage.transaction(workspaceId, async tx => {
    let total = 0;
    const fields: Record<string, { filled: number; values: Record<string, number> }> = {};
    await each(tx, entityType, async ({ data }) => {
      total++;
      for (const [name, value] of Object.entries(data)) {
        if (value === undefined || value === null || value === '') continue;
        const field = fields[name] ??= { filled: 0, values: {} };
        field.filled++;
        const key = typeof value === 'object' ? JSON.stringify(value) : String(value);
        if (key.length <= 200 && (key in field.values || Object.keys(field.values).length < 200))
          field.values[key] = (field.values[key] ?? 0) + 1;
      }
    });
    return { total, fields };
  });
}

/** Applies a version's migration in one transaction: remap choice values, delete field data. Idempotent. */
export async function migrateRecords(storage: StorageConnection, workspaceId: string, entityType: string, migration: RecordMigration) {
  return storage.transaction(workspaceId, async tx => {
    const changed: { id: string; updatedAt: string; data: Record<string, unknown> }[] = [];
    await each(tx, entityType, async record => {
      const data = { ...record.data };
      let touched = false;
      for (const { field, from, to } of migration.remap)
        if (data[field] === from) { data[field] = to; touched = true; }
      for (const field of migration.clear)
        if (field in data) { delete data[field]; touched = true; }
      if (touched) changed.push({ ...record, data });
    });
    for (const record of changed) {
      const updated = await tx.entities.update(tx.orgId, entityType, record.id, { data: record.data, expectedUpdatedAt: record.updatedAt });
      if (!updated) throw new Error('A record changed while its data was being migrated; publish again');
    }
    return { updated: changed.length };
  });
}

/** Runs a records request against a storage connection. */
export async function runRecordsRequest(storage: StorageConnection, entityType: string, request: RecordsRequest): Promise<RecordsResult> {
  return request.kind === 'stats'
    ? { stats: await recordStats(storage, request.workspaceId, entityType) }
    : migrateRecords(storage, request.workspaceId, entityType, request);
}
