import { defineApp } from "@embody/host";
import tracker from "./src/tracker.js";
import { readFileSync } from 'node:fs';
import { defineGenUi, defineView, withGenUi } from '@embody/genui';
import { boardSchema } from './src/board-schema.js';
import { workspaceSchema } from './src/workspace-schema.js';
import { workspaceActions } from './src/workspace.js';
const resource = { text: readFileSync(new URL(import.meta.url.endsWith('.ts') ? './dist/kanban-app.html' : './kanban-app.html', import.meta.url), 'utf8') };
export const boardCallableTargets = ['tracker.getBoard', 'tracker.moveTask', 'tracker.addComment', ...Object.keys(workspaceActions).map(key => `tracker.${key}`)];

export default withGenUi(defineApp({
  appId: "kanban", version: "0.1.0", plugins: [tracker],
  port: 3031, sqlitePath: ".embody/kanban.sqlite",
}), defineGenUi({
  views: { board: defineView({
    kind: 'custom', version: '2.0.0', props: boardSchema,
    description: 'Interactive project board with editable lists, ordered cards, card details, filters and alternate views.',
    callableTargets: boardCallableTargets, fallback: 'text',
    resource,
  }), workspace: defineView({ kind: 'custom', version: '2.0.0', props: workspaceSchema, callableTargets: boardCallableTargets, fallback: 'text', resource }) },
  actions: { 'tracker.getBoard': 'board', 'tracker.getWorkspace': 'workspace' },
}));
