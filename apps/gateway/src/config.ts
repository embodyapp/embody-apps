import { z } from 'zod';

const credential = z.object({
  id: z.string().min(1), hash: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.iso.datetime(), revoked: z.boolean().optional(),
  principal: z.object({ orgId: z.string().min(1), actorId: z.string().min(1),
    actorType: z.enum(['human', 'agent']), roles: z.array(z.string()), scopes: z.array(z.string()).min(1) }),
});
export const credentialsSchema = z.array(credential).min(1);
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const records = credentialsSchema.parse(JSON.parse(env.GATEWAY_CREDENTIALS_JSON ?? '[]'));
  const orgId = env.DEMO_ORG_ID ?? 'demo';
  if (records.some(record => record.principal.orgId !== orgId)) throw new Error('Demo credentials must use DEMO_ORG_ID');
  if (!env.GATEWAY_JWT_SECRET || Buffer.byteLength(env.GATEWAY_JWT_SECRET) < 32) throw new Error('GATEWAY_JWT_SECRET must contain at least 32 bytes');
  for (const name of ['KANBAN_DATABASE_URL', 'CRM_DATABASE_URL'] as const) {
    if (!env[name] || !/^postgres(ql)?:/.test(env[name]!)) throw new Error(`${name} is required`);
  }
  const port = z.coerce.number().int().min(0).max(65535).parse(env.PORT ?? '8080');
  return { orgId, records, signingKey: Buffer.from(env.GATEWAY_JWT_SECRET), port,
    issuer: 'embody-demo', kanbanUrl: env.KANBAN_DATABASE_URL!, crmUrl: env.CRM_DATABASE_URL!,
    caFile: env.DATABASE_CA_FILE };
}
