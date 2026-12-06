import type { AppSummary, CredentialSummary } from "../../src/workspace/control.js";
import type { PreviewProps } from "../../src/builder/schemas.js";
import type { Draft } from "../../src/builder/spec.js";
import type { ChatReply, ChatToolCall } from "../../src/workspace/chat.js";
import type { DeploymentSummary, PublishPlan, TargetView } from "../../src/publish/plugin.js";

/** One release of any app, from the gateway's release log (publish.versions). */
export interface ReleaseRow {
  releaseId: string; version: number; name: string; title: string | null;
  source: "admin" | "cli" | "bundled" | "hosted"; state: "deploying" | "live" | "kept" | "failed" | "retired";
  live: boolean; artifact: { kind: string; digest: string; runtime?: string; uri?: string };
  runner: { provider: string; service?: string } | null; changes: string[]; createdBy: string; createdAt: string;
  liveAt: string | null; revisions: number; deleted: string[]; endpoint: string | null; rollbackBlocked: string | null;
}
export interface VersionsPage {
  appId: string; name: string; title: string | null; canRollback: boolean; deploymentId: string | null;
  items: ReleaseRow[]; nextCursor: string | null;
}
export interface AppsPage { apps: AppSummary[]; nextCursor: string | null; total: number }
/** An edit of a code app (code.* actions). */
export interface CodeEdit {
  id: string; appId: string; name: string;
  status: "working" | "ready" | "failed" | "publishing" | "published" | "discarded";
  requestedBy: string; messages: { role: "user" | "assistant"; text: string; at: string }[];
  changes: { path: string; change: "added" | "modified" | "deleted" }[]; diff: string;
  checks: { name: string; ok: boolean; output: string }[]; error: string | null; canPublish: boolean;
}
import type { GcpTarget } from "../../src/publish/providers/gcp.js";

export type { AppSummary, CredentialSummary, PreviewProps, ChatReply, DeploymentSummary, PublishPlan, TargetView, GcpTarget };
export interface Decisions {
  choices: { field: string; value: string; to: string }[];
  fields: { field: string; action: "hide" | "delete" }[];
}
export type CheckResult = { ok: boolean; steps: { name: string; ok: boolean; detail?: string }[] };
export interface StoredConversation {
  id: string;
  data: { title: string; messages: { role: "user" | "assistant"; content: Record<string, unknown>[] }[] };
}
export type AppState = AppSummary["state"];
export interface AppDetail extends AppSummary {
  tools: { name: string; title: string | null; description: string | null; effect: string | null }[];
  views: string[];
  /** The view that opens this app full-page, when you can open it. */
  open: { target: string; name: string; view: NonNullable<ChatToolCall["view"]> } | null;
}

/** Why `open` is null, in words for the person. */
export function closedReason(app: AppDetail) {
  if (app.name === "admin") return "This is the admin app, which you're already in";
  if (app.state === "disabled") return "Disabled apps can't be opened";
  if (app.state === "unavailable" || app.state === "deleted") return "This app is unavailable right now";
  return app.views.length ? "This app has no view you can open" : "This app has no view to open";
}
export interface DraftRecord {
  id: string;
  data: {
    name: string;
    spec: Draft;
    status: "editing" | "exported" | "deployed" | "discarded";
    history: { role: "user" | "assistant"; text: string }[];
    appDeploymentId?: string;
    baseReleaseId?: string;
  };
}

/** Every request is one admin action, run through the workspace gateway with your credential. */
async function action<T>(target: string, input: object = {}): Promise<T> {
  const response = await fetch(`/api/execute/admin/${target}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message ?? `Request failed (${response.status})`);
  return data as T;
}

export const api = {
  whoami: () => action<{ workspaceId: string; name: string }>("workspace.whoami"),
  /** One page of apps (50), by name, optionally matching words in the name or title. */
  apps: (input: { q?: string; cursor?: string; limit?: number } = {}) => action<AppsPage>("catalog.list", input),
  /** Every version of any app (Builder, CLI, bundled or hosted), newest first, 20 at a time. */
  versions: (appId: string, cursor?: string) => action<VersionsPage>("publish.versions", { appId, ...(cursor ? { cursor } : {}) }),
  rollbackTo: (appId: string, releaseId: string) => action<DeploymentSummary | null>("publish.rollbackTo", { appId, releaseId }),
  /** Whether an app is a code app this Admin can edit, and its open edit. */
  codeTarget: (appId: string) => action<{ code: boolean; busy: string | null; edit: CodeEdit | null }>("code.target", { appId }),
  codeStart: (appId: string, request: string) => action<CodeEdit>("code.start", { appId, request }),
  codeReply: (editId: string, request: string) => action<CodeEdit>("code.reply", { editId, request }),
  codeGet: (editId: string) => action<CodeEdit>("code.get", { editId }),
  codeDiscard: (editId: string) => action<CodeEdit>("code.discard", { editId }),
  codePublish: (editId: string) => action<CodeEdit & { restarting: boolean }>("code.publish", { editId }),
  /** Resolves once the gateway answers again (after a restart). */
  waitForGateway: async () => {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { await action("workspace.whoami"); return; } catch { /* still restarting */ }
    }
    throw new Error("The gateway did not come back; check the local stack");
  },
  app: (appId: string) => action<AppDetail>("catalog.get", { appId }),
  setState: (appId: string, enabled: boolean, expectedRevision: number) =>
    action<AppSummary>(enabled ? "lifecycle.enable" : "lifecycle.disable", { appId, expectedRevision }),
  credentials: (appId: string) => action<CredentialSummary[]>("access.list", { appId }),
  issue: (input: { appId: string; name: string; actorType: string; role: string; expiresInDays: number; scopes: string[] }) =>
    action<{ token: string; credential: CredentialSummary }>("access.issue", input),
  revoke: (credentialId: string, expectedRevision: number) =>
    action<CredentialSummary>("access.revoke", { credentialId, expectedRevision }),
  draft: (id: string) => action<DraftRecord>("drafts.draft.get", { id }),
  reply: (message: string, draftId: string | null) =>
    action<{ draftId: string | null; reply: string; problems: string[] }>("assistant.reply", {
      message,
      ...(draftId ? { draftId } : {}),
    }),
  preview: (draftId: string) => action<PreviewProps>("preview.show", { draftId }),
  press: (input: unknown) => action<PreviewProps>("preview.press", input as object),
  exportConfig: (draftId: string) => action<{ source: string }>("export.config", { draftId }),
  chat: (input: {
    conversationId?: string;
    message?: string;
    toolResults?: { toolUseId: string; content: string; isError: boolean }[];
  }) => action<ChatReply>("chat.reply", input),
  conversation: (id: string) => action<StoredConversation>("chat.conversation.get", { id }),
  publishTargets: () => action<{ targets: TargetView[]; kinds: "gcp"[] }>("publish.targets"),
  saveTarget: (config: GcpTarget) => action<TargetView>("publish.saveTarget", { kind: "gcp", config }),
  removeTarget: (target: string) => action<{ removed: boolean }>("publish.removeTarget", { target }),
  checkTarget: (target: string) => action<CheckResult>("publish.check", { target }),
  publish: (draftId: string, target: string, decisions?: Decisions) =>
    action<DeploymentSummary>("publish.deploy", { draftId, target, ...(decisions ? { decisions } : {}) }),
  /** The change plan of an edit (or a changed published draft); null for a draft never published. */
  plan: (draftId: string) => action<PublishPlan | null>("publish.plan", { draftId }),
  edit: (deploymentId: string, restart = false) =>
    action<{ draftId: string; baseVersion: number; created: boolean }>("publish.edit", { deploymentId, restart }),
  /** The deployment of a draft or a published app, or null when it was never published. */
  deployment: (input: { draftId: string } | { appId: string } | { deploymentId: string }) =>
    action<DeploymentSummary | null>("publish.status", input),
  /** Every app published from the Builder, newest first. */
  published: () => action<DeploymentSummary[]>("publish.list"),
  /** Runs a published app's live version again when it stopped (for example after a restart). */
  resume: (deploymentId: string) => action<DeploymentSummary>("publish.resume", { deploymentId }),
  rollback: (deploymentId: string, releaseId?: string) =>
    action<DeploymentSummary>("publish.rollback", { deploymentId, ...(releaseId ? { releaseId } : {}) }),
  deleteApp: (deploymentId: string, confirmName: string) =>
    action<DeploymentSummary>("publish.delete", { deploymentId, confirmName }),
};

/** Publishing steps in order, with the words people see. */
export const PUBLISH_STEPS = [
  ["pending", "Queued"],
  ["provisioning", "Database"],
  ["deploying", "Service"],
  ["migrating", "Records"],
  ["registering", "Catalog"],
  ["live", "Live"],
] as const;
export const publishLabel: Record<DeploymentSummary["status"], string> = {
  pending: "Queued",
  provisioning: "Setting up its database",
  deploying: "Starting the app",
  migrating: "Updating its records",
  registering: "Adding it to the workspace",
  live: "Live",
  failed: "Failed",
  deleted: "Deleted",
};
export const publishing = (d: DeploymentSummary | null) =>
  !!d && ["pending", "provisioning", "deploying", "migrating", "registering"].includes(d.status);

export const sourceLabel: Record<ReleaseRow["source"], string> = {
  admin: "Builder",
  cli: "CLI",
  bundled: "Built in",
  hosted: "Built in (hosted)",
};
export const releaseStateLabel: Record<ReleaseRow["state"], string> = {
  deploying: "Deploying",
  live: "Live",
  kept: "Kept",
  failed: "Failed",
  retired: "Retired",
};

export const stateLabel: Record<AppState, string> = {
  ready: "Running",
  idle: "Sleeping",
  unavailable: "Unavailable",
  disabled: "Disabled",
  deleted: "Deleted",
};
