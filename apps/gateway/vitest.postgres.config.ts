import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/postgres.integration.ts'], testTimeout: 60_000 } });
