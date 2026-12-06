import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';

/**
 * A code app's source, as files: what an edit starts from, what a published version keeps (so
 * a rollback can bring it back), and what an edit changed. Build output, dependencies and local
 * data are never part of it.
 */
const SKIP_DIRS = new Set(['node_modules', 'dist', '.embody', 'coverage', '.git', '.turbo', 'test-results', 'playwright-report']);
const SKIP_FILE = /\.(sqlite|db)(-wal|-shm|-journal)?$|\.log$|^\.env($|\.)|\.tsbuildinfo$/;
export type SourceFiles = Record<string, string>;

/** Every source file of `dir` by relative path (base64), sorted. */
export async function readSource(dir: string): Promise<SourceFiles> {
  const files: SourceFiles = {};
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(join(current, entry.name)); continue; }
      if (!entry.isFile() || SKIP_FILE.test(entry.name)) continue;
      const full = join(current, entry.name);
      files[relative(dir, full).split(sep).join('/')] = (await readFile(full)).toString('base64');
    }
  };
  await walk(dir);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}

/** Makes `dir`'s source exactly `files`: writes changed files, removes ones not in it. */
export async function writeSource(dir: string, files: SourceFiles) {
  const current = await readSource(dir);
  for (const path of Object.keys(current)) if (!(path in files)) await unlink(join(dir, path));
  for (const [path, data] of Object.entries(files)) {
    if (current[path] === data) continue;
    if (path.split('/').some(part => part === '..' || SKIP_DIRS.has(part))) throw new Error(`Refusing to write ${path}`);
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), Buffer.from(data, 'base64'));
  }
}

export interface Change { path: string; change: 'added' | 'modified' | 'deleted' }
/** Which files differ, and a unified diff (capped), between two sources. */
export async function compareSource(before: SourceFiles, after: SourceFiles, maxBytes = 200_000) {
  const changes: Change[] = [];
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[path] === after[path]) continue;
    changes.push({ path, change: !(path in before) ? 'added' : !(path in after) ? 'deleted' : 'modified' });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  if (!changes.length) return { changes, diff: '' };
  const root = await mkdtemp(join(tmpdir(), 'embody-diff-'));
  try {
    for (const [side, files] of [['a', before], ['b', after]] as const)
      for (const { path } of changes) if (files[path] !== undefined) {
        await mkdir(dirname(join(root, side, path)), { recursive: true });
        await writeFile(join(root, side, path), Buffer.from(files[path]!, 'base64'));
      }
    await mkdir(join(root, 'a'), { recursive: true }); await mkdir(join(root, 'b'), { recursive: true });
    const { output } = await run('diff', ['-ruN', 'a', 'b'], root, 30_000);
    return { changes, diff: output.length > maxBytes ? `${output.slice(0, maxBytes)}\n… (diff cut at ${maxBytes} bytes)` : output };
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** Runs a command, collecting its output (both streams, capped), with a deadline. */
export function run(command: string, args: string[], cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv = process.env, input?: string) {
  return new Promise<{ code: number; output: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let output = '';
    const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-2_000_000); };
    child.stdout!.on('data', collect); child.stderr!.on('data', collect);
    if (input !== undefined) child.stdin!.end(input);
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, output }); });
  });
}
