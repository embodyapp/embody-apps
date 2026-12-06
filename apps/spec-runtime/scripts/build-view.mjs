// Builds the one view resource every spec app shares. The app writes its spec into the
// placeholder when it boots, so publishing a new app never needs a build.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';
const result = await build({ entryPoints: ['src/browser.mjs'], bundle: true, write: false,
  format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof' });
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const digest = createHash('sha256').update(script).digest('base64');
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"><title>App view</title></head><body><main aria-label="App view"></main><p id="connection" role="status">Connecting…</p><script type="application/json" id="spec-app">__SPEC_APP_CONFIG__</script><script>${script}</script></body></html>`;
if (Buffer.byteLength(html) > 900_000) throw new Error('Spec view resource leaves too little room for a spec');
await mkdir('dist', { recursive: true });
await writeFile('dist/spec-view.html', html);
const frameworkDist = new URL('.', import.meta.resolve('@embody/genui'));
for (const file of ['THIRD-PARTY-LICENSES.txt', 'THIRD-PARTY-LICENSES.json'])
  await cp(new URL(file, frameworkDist), `dist/${file}`);
console.log(`Spec view resource: ${Buffer.byteLength(html)} bytes`);
