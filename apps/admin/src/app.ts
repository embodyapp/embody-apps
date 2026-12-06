import { readFileSync } from 'node:fs';
import { defineApp } from '@embody/host';
import { defineGenUi, defineView, withGenUi } from '@embody/genui';
import { embodyTheme } from '@embody-apps/codex-theme';
import { adminPlugins, type AdminOptions } from './plugins.js';
export { ADMIN_SCOPES, type AdminOptions } from './plugins.js';
export type { Platform } from './platform.js';
export type { DeploymentProvider, ComputeProvider, DatabaseProvider, SecretStore, ServiceSpec, ServiceStatus } from './publish/providers/provider.js';
export { localProvider, type LocalRunner } from './publish/providers/local.js';
export { gcpProvider, gcpTargetSchema, type GcpEnvironment, type GcpTarget } from './publish/providers/gcp.js';
import { previewSchema } from './builder/schemas.js';

const html = readFileSync(new URL(import.meta.url.endsWith('.ts') ? '../dist/preview-app.html' : '../preview-app.html', import.meta.url), 'utf8');

/** The admin app. Whoever runs it next to the gateway passes the gateway's store as `platform`. */
export function createAdminApp(options: AdminOptions = {}) {
  return withGenUi(defineApp({
    appId: 'admin', version: '0.1.0', title: 'Admin',
    description: 'Manage the apps in this workspace, their access and state, and design new apps in chat.',
    instructions: 'Use catalog.list to see apps. To design a new app, start from templates.list or describe it, save it with drafts.save, then call preview.show so the person sees it. Only a person can publish a draft (from the Builder page); publish.status and publish.list show how publishing went. Tokens can only be issued from the admin web page.',
    plugins: adminPlugins(options), port: 3034, sqlitePath: '.embody/admin.sqlite',
  }), defineGenUi({
    views: { preview: defineView({
      kind: 'standard', version: '0.2.0', props: previewSchema,
      description: 'An app draft\'s view with sample rows. Buttons change sample data only.',
      callableTargets: ['preview.show', 'preview.press'], fallback: 'text',
      resource: embodyTheme.apply({ text: html }),
    }) }, actions: { 'preview.show': 'preview', 'preview.press': 'preview' },
  }));
}
