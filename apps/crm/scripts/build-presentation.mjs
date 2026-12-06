import { brandCss } from '@embody-apps/codex-theme';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, cp } from 'node:fs/promises';
const result = await build({ entryPoints: ['src/browser.mjs'], bundle: true, write: false,
  format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof' });
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const digest = createHash('sha256').update(script).digest('base64');
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"><title>Embody hosting CRM</title></head><body><main aria-label="Hosting sales workbench"></main><p id="connection" role="status">Connecting…</p><script>${script}</script></body></html>`;
if (Buffer.byteLength(html) > 1_048_576) throw new Error('GenUI resource exceeds 1 MiB');
await mkdir('dist', { recursive: true });
await writeFile('dist/crm-app.html', html);
await cp('src/workbench.css', 'dist/src/workbench.css');
const frameworkDist = new URL('.', import.meta.resolve('@embody/genui'));
for (const file of ['THIRD-PARTY-LICENSES.txt', 'THIRD-PARTY-LICENSES.json'])
  await cp(new URL(file, frameworkDist), `dist/${file}`);

// The minimal CRM uses the same static MCP Apps bridge as Kanban.
const crmResult = await build({ entryPoints: ['src/crm-browser.mjs'], bundle: true, write: false,
  format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof' });
const crmScript = crmResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const crmDigest = createHash('sha256').update(crmScript).digest('base64');
const { readFile } = await import('node:fs/promises');
const sharedCss = await readFile(new URL(import.meta.resolve('@embody-apps/kanban-design/theme.css')), 'utf8');
const crmCss = await readFile('src/crm.css', 'utf8');
const crmHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${crmDigest}'; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"><title>CRM</title><style>${brandCss}\n${sharedCss}\n${crmCss}</style></head><body><main aria-label="Minimal CRM workspace"></main><p id="connection" role="status">Connecting…</p><script>${crmScript}</script></body></html>`;
if (Buffer.byteLength(crmHtml) > 1_048_576) throw new Error('CRM resource exceeds 1 MiB');
await writeFile('dist/minimal-crm.html', crmHtml);
