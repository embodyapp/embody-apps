import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/scale.integration.ts'], testTimeout: 900_000 } });
