/** Draft storage helpers shared by the Builder's plugins and publishing. */
import { HookVetoError, z, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import { draftSchema } from './schemas.js';

export const deny = (message: string): never => { throw new HookVetoError(message); };
export const drafts = (ctx: KernelContext) =>
  ctx.entities.draft as unknown as EntityStoreAccessor<z.output<typeof draftSchema>>;

/** The most recently saved draft, or undefined when there are none. */
export const latestDraft = async (ctx: KernelContext) =>
  (await drafts(ctx).list({ sort: { field: 'savedAt', direction: 'desc' }, limit: 1 }))[0];
