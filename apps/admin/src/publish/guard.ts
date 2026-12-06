import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Writes made by the publish plugin's own code. Hooks refuse generated CRUD writes to
 * deployments, and any write marking a draft deployed, unless they run inside `asPublisher`.
 */
const publishing = new AsyncLocalStorage<true>();
export const asPublisher = <T>(write: () => Promise<T>) => publishing.run(true, write);
export const isPublisher = () => publishing.getStore() === true;
