import { join } from 'node:path';
import { run } from './source.js';

/** A code app this Admin can edit: its folder in the workspace and its package name. */
export interface CodeApp { readonly name: string; readonly dir: string; readonly pkg: string }

/** Makes the change a person asked for in the app's folder; `sessionId` continues an edit. */
export type CodeAgent = (input: { app: CodeApp; request: string; sessionId: string | null }) =>
  Promise<{ sessionId: string | null; reply: string }>;

const instructions = (app: CodeApp) => `You are changing the "${app.name}" Embody app. Its source is this folder, and you may change files only here.
Make exactly the change the person asks for, in the app's existing style. Keep stored data safe: schema changes are expand-only (new fields optional, nothing renamed or removed), and invariants are enforced in server-side hooks or actions, not only in views.
Add or update tests for what you change, then run \`pnpm typecheck\` and \`pnpm test\` here and fix what fails.
Never touch secrets, .env files, databases, other apps or the framework snapshot. Don't commit.
Finish with two or three plain sentences for the person: what changed and what they will see.`;

/**
 * Claude Code, headless, in the app's folder: file edits are accepted only inside that folder
 * (`acceptEdits` covers the working directory), and the only commands allowed are the app's own
 * typecheck, test and build scripts. The prompt goes in on stdin, never on the command line.
 */
export function claudeAgent(options: { command?: string; timeoutMs?: number } = {}): CodeAgent {
  return async ({ app, request, sessionId }) => {
    const env = { ...process.env };
    // Started from inside another Claude Code session, the CLI would treat itself as nested
    // (its sign-in variables stay: they are how it authenticates).
    delete env['CLAUDECODE'];
    delete env['CLAUDE_CODE_ENTRYPOINT'];
    const args = ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(pnpm typecheck)', 'Bash(pnpm test)', 'Bash(pnpm build)',
      '--append-system-prompt', instructions(app), ...(sessionId ? ['--resume', sessionId] : [])];
    const { code, output } = await run(options.command ?? 'claude', args, app.dir, options.timeoutMs ?? 20 * 60_000, env, request);
    const json = output.split('\n').map(line => line.trim()).filter(line => line.startsWith('{')).at(-1);
    let parsed: { result?: string; session_id?: string; is_error?: boolean } = {};
    try { parsed = json ? JSON.parse(json) : {}; } catch { /* reported below */ }
    if (code !== 0 || parsed.is_error || typeof parsed.result !== 'string')
      throw new Error(`The coding agent stopped: ${(parsed.result ?? output).trim().slice(-400) || `exit ${code}`}`);
    return { sessionId: parsed.session_id ?? sessionId, reply: parsed.result.trim() };
  };
}

export interface Check { name: string; ok: boolean; output: string }
/** The app's own typecheck and tests, from the workspace root. */
export function packageChecks(root: string) {
  return async (app: CodeApp): Promise<Check[]> => {
    const checks: Check[] = [];
    for (const script of ['typecheck', 'test']) {
      const { code, output } = await run('pnpm', ['--filter', app.pkg, script], root, 15 * 60_000);
      checks.push({ name: script, ok: code === 0, output: output.trim().slice(-4000) });
      if (code !== 0) break;
    }
    return checks;
  };
}
/** Builds the app's package (what the gateway runs). */
export const packageBuild = (root: string) => async (app: CodeApp) => {
  const { code, output } = await run('pnpm', ['--filter', app.pkg, 'build'], root, 15 * 60_000);
  if (code !== 0) throw new Error(`The build failed: ${output.trim().slice(-600)}`);
};
export const appDir = (root: string, folder: string) => join(root, folder);
