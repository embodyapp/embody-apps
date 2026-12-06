import { z } from 'zod';

export const workspaceIdSchema = z.string().regex(/^ws_[a-z0-9]{8,64}$/, 'DEMO_WORKSPACE_ID must look like ws_demo0001');

/**
 * Hosted profile: the gateway only. Credentials and the app catalog live in the platform schema;
 * every app (Kanban, CRM, Admin, published apps) is its own HTTPS service, reached through the
 * catalog. App database URLs are no longer the gateway's: each app's service holds its own.
 */
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const workspaceId = workspaceIdSchema.parse(env.DEMO_WORKSPACE_ID);
  if (env.GATEWAY_CREDENTIALS_JSON) throw new Error('GATEWAY_CREDENTIALS_JSON is no longer used; credentials live in the platform store');
  if (!env.GATEWAY_JWT_SECRET || Buffer.byteLength(env.GATEWAY_JWT_SECRET) < 32) throw new Error('GATEWAY_JWT_SECRET must contain at least 32 bytes');
  if (!env.PLATFORM_DATABASE_URL || !/^postgres(ql)?:/.test(env.PLATFORM_DATABASE_URL)) throw new Error('PLATFORM_DATABASE_URL is required');
  const port = z.coerce.number().int().min(0).max(65535).parse(env.PORT ?? '8080');
  return { workspaceId, signingKey: Buffer.from(env.GATEWAY_JWT_SECRET), port,
    issuer: 'embody-demo', platformUrl: env.PLATFORM_DATABASE_URL, caFile: env.DATABASE_CA_FILE,
    /** Legacy bundled-app databases (local smoke only); the hosted gateway ignores them. */
    kanbanUrl: env.KANBAN_DATABASE_URL, crmUrl: env.CRM_DATABASE_URL };
}
