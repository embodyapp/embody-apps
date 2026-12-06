import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['browser/*.test.mjs'], testTimeout: 60000, hookTimeout: 30000 } });
