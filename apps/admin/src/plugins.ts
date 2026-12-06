import drafts from './builder/drafts.js';
import preview from './builder/preview.js';
import exporter from './builder/export.js';
import templates from './builder/templates.js';
import { assistantPlugin, type AskDesigner } from './builder/assistant.js';
import { chatPlugin, type ChatModel } from './workspace/chat.js';
import { accessPlugin, catalogPlugin, lifecyclePlugin, workspacePlugin } from './workspace/control.js';
import type { Platform } from './platform.js';
import type { DeploymentProvider } from './publish/providers/provider.js';
import type { GcpEnvironment } from './publish/providers/gcp.js';
import { publishPlugin } from './publish/plugin.js';
import { codePlugin, type CodeOptions } from './code/plugin.js';

export interface AdminOptions {
  /** The gateway's catalog and credentials. Without it, control actions refuse. */
  readonly platform?: Platform;
  /** The Builder's designer; defaults to Claude with ANTHROPIC_API_KEY. */
  readonly designer?: AskDesigner;
  /** The workspace chat's model; defaults to Claude with ANTHROPIC_API_KEY. */
  readonly chatModel?: ChatModel;
  /** Where drafts can be published (for example `localProvider(...)`). None: publishing refuses. */
  readonly deployTargets?: readonly DeploymentProvider[];
  /** Lets people add Google Cloud targets in Settings: the gateway's signing key and how to reach GCP. */
  readonly gcp?: GcpEnvironment;
  /** Editing code apps (Kanban, CRM, Admin) from Admin: local stack only, next to their source. */
  readonly code?: CodeOptions;
}

export const adminPlugins = (options: AdminOptions = {}) => {
  const code = codePlugin(options.platform, options.code);
  return [
  catalogPlugin(options.platform), lifecyclePlugin(options.platform),
  accessPlugin(options.platform), workspacePlugin(options.platform),
  drafts, preview, exporter, templates, assistantPlugin(options.designer),
  chatPlugin(options.platform, options.chatModel),
  publishPlugin(options.platform, { providers: options.deployTargets ?? [], ...(options.gcp ? { gcp: options.gcp } : {}), code }),
  code.plugin,
  ];
};

/** Scopes a person needs to use every admin action (gateway app scope plus each plugin). */
export const ADMIN_SCOPES = ['admin:*', 'catalog:*', 'lifecycle:*', 'access:*', 'workspace:*',
  'drafts:*', 'preview:*', 'export:*', 'templates:*', 'assistant:*', 'chat:*', 'publish:*', 'code:*'] as const;
