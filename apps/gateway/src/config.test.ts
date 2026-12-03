import { expect, it } from 'vitest';
import { readConfig } from './config.js';

const base = { GATEWAY_JWT_SECRET: 'a'.repeat(32), DEMO_WORKSPACE_ID: 'ws_demo0001',
  KANBAN_DATABASE_URL: 'postgresql://localhost/a', CRM_DATABASE_URL: 'postgresql://localhost/b',
  PLATFORM_DATABASE_URL: 'postgresql://localhost/p' };

it('requires the hosted settings and rejects the legacy env credential list', () => {
  expect(() => readConfig({})).toThrow();
  expect(readConfig(base)).toMatchObject({ workspaceId: 'ws_demo0001', platformUrl: 'postgresql://localhost/p' });
  expect(() => readConfig({ ...base, DEMO_WORKSPACE_ID: 'demo' })).toThrow('ws_demo0001');
  expect(() => readConfig({ ...base, PLATFORM_DATABASE_URL: undefined })).toThrow('PLATFORM_DATABASE_URL');
  expect(() => readConfig({ ...base, GATEWAY_CREDENTIALS_JSON: '[]' })).toThrow('no longer used');
});
