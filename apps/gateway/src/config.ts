import { z } from 'zod';

export const workspaceIdSchema = z.string().regex(/^ws_[a-z0-9]{8,64}$/, 'DEMO_WORKSPACE_ID must look like ws_demo0001');

/** Hosted profile: credentials and the app catalog live in the platform schema, not in env. */
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const workspaceId = workspaceIdSchema.parse(env.DEMO_WORKSPACE_ID);
  if (env.GATEWAY_CREDENTIALS_JSON) throw new Error('GATEWAY_CREDENTIALS_JSON is no longer used; credentials live in the platform store');
  if (!env.GATEWAY_JWT_SECRET || Buffer.byteLength(env.GATEWAY_JWT_SECRET) < 32) throw new Error('GATEWAY_JWT_SECRET must contain at least 32 bytes');
  for (const name of ['KANBAN_DATABASE_URL', 'CRM_DATABASE_URL', 'PLATFORM_DATABASE_URL'] as const) {
    if (!env[name] || !/^postgres(ql)?:/.test(env[name]!)) throw new Error(`${name} is required`);
  }
  const port = z.coerce.number().int().min(0).max(65535).parse(env.PORT ?? '8080');
  return { workspaceId, signingKey: Buffer.from(env.GATEWAY_JWT_SECRET), port,
    issuer: 'embody-demo', kanbanUrl: env.KANBAN_DATABASE_URL!, crmUrl: env.CRM_DATABASE_URL!,
    platformUrl: env.PLATFORM_DATABASE_URL!, caFile: env.DATABASE_CA_FILE };
}
