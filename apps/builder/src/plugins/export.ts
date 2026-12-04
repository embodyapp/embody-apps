import { definePlugin, z } from '@embody/core';
import { toConfig } from '../spec.js';
import { drafts } from '../shared.js';

const input = z.object({ draftId: z.string() });
const output = z.object({ fileName: z.literal('embody.config.ts'), source: z.string() });

/** Turns a draft into a runnable Embody app config. Read-only: it never changes the draft. */
export default definePlugin({
  id: 'export', version: '0.1.0', dependsOn: ['drafts'],
  actions: {
    config: {
      title: 'Export app config', effect: 'read', idempotent: true,
      description: 'Generate the embody.config.ts for a draft: one plugin, one entity, one action per button.',
      input, output,
      handler: async ({ draftId }: z.output<typeof input>, ctx) =>
        ({ fileName: 'embody.config.ts' as const, source: toConfig((await drafts(ctx).get(draftId)).data.spec) }),
    },
  },
});
