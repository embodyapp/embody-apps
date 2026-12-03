import { expect, it } from 'vitest';
import { readConfig } from './config.js';
it('rejects missing production credentials and cross-organization principals', () => {
  expect(() => readConfig({})).toThrow();
  expect(() => readConfig({GATEWAY_JWT_SECRET:'a'.repeat(32),KANBAN_DATABASE_URL:'postgresql://localhost/a',CRM_DATABASE_URL:'postgresql://localhost/b',
    GATEWAY_CREDENTIALS_JSON:JSON.stringify([{id:'wrong-org',hash:'b'.repeat(64),expiresAt:'2030-01-01T00:00:00Z',principal:{orgId:'other',actorId:'owner',actorType:'human',roles:['owner'],scopes:['kanban:*']}}])})).toThrow('DEMO_ORG_ID');
});
