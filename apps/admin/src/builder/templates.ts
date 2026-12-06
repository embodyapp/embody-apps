import { definePlugin, NotFoundError, z } from '@embody/core';
import { DraftSchema } from './spec.js';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';

export { TEMPLATES };

const summary = z.object({ id: z.string(), name: z.string(), description: z.string(), view: z.enum(['card', 'list']) });
const getInput = z.object({ id: z.string() });

export default definePlugin({
  id: 'templates', version: '0.1.0',
  actions: {
    list: {
      title: 'List app templates', effect: 'read', idempotent: true,
      description: 'Starter app specs to copy into drafts.save.',
      input: z.object({}), output: z.array(summary),
      handler: () => Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.appName, description: t.description, view: t.view.kind })),
    },
    get: {
      title: 'Get an app template', effect: 'read', idempotent: true,
      description: 'The full spec of one template.',
      input: getInput, output: DraftSchema,
      handler: ({ id }: z.output<typeof getInput>) => {
        const template = TEMPLATES[id];
        if (!template) throw new NotFoundError(`No template "${id}". Call templates.list.`);
        return template;
      },
    },
  },
});
