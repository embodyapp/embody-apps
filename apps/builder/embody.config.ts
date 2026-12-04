import { readFileSync } from 'node:fs';
import { defineApp } from '@embody/host';
import { defineGenUi, defineView, withGenUi } from '@embody/genui';
import { embodyTheme } from '@embody-apps/codex-theme';
import { plugins } from './src/plugins/index.js';
import { previewSchema } from './src/schemas.js';

const html = readFileSync(new URL(import.meta.url.endsWith('.ts') ? './dist/preview-app.html' : './preview-app.html', import.meta.url), 'utf8');

export default withGenUi(defineApp({
  appId: 'builder', version: '0.1.0', title: 'App Builder',
  description: 'Design a small Embody app in chat: describe it, preview its view with sample data, export its config.',
  instructions: 'Start from templates.list or describe the app, save it with drafts.save, then call preview.show so the person sees it. Change the spec and save again until they are happy, then export.config.',
  plugins, port: 3034, sqlitePath: '.embody/builder.sqlite',
}), defineGenUi({
  views: { preview: defineView({
    kind: 'standard', version: '0.1.0', props: previewSchema,
    description: 'An app draft\'s view with sample rows. Buttons change sample data only.',
    callableTargets: ['preview.show', 'preview.press'], fallback: 'text',
    resource: embodyTheme.apply({ text: html }),
  }) }, actions: { 'preview.show': 'preview', 'preview.press': 'preview' },
}));
