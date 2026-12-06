// Read-only release check: compare deployed MCP Apps HTML with the local build.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import kanban from '../../kanban/dist/embody.config.js';
import crm from '../../crm/dist/embody.config.js';

// Optional argument: another workspace URL of a gateway (e.g. a no-traffic revision's tagged URL),
// with its agent token in GATEWAY_ENV_FILE.
const env = parseEnv(await readFile(process.env.GATEWAY_ENV_FILE ?? new URL('../.env', import.meta.url), 'utf8'));
const url = process.argv[2] ?? `https://embody-demo-vtnbajr3sq-lz.a.run.app/w/${env.DEMO_WORKSPACE_ID}`;
if ((!process.argv[2] && env.EMBODY_GATEWAY_URL !== url) || !env.DEMO_AGENT_TOKEN) throw new Error('Expected demo gateway configuration is missing');
const hash = value => createHash('sha256').update(value).digest('hex');
const views = [
  ['ui://kanban/board@2.0.0', kanban.genui.views.board],
  ['ui://kanban/workspace@2.0.0', kanban.genui.views.workspace],
  ['ui://crm/crm@1.0.0', crm.genui.views.crm],
  ['ui://crm/workbench@0.2.0', crm.genui.views.workbench],
];
const client = new Client({ name: 'styled-release-verification', version: '1.0.0' }, {
  capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
});
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${env.DEMO_AGENT_TOKEN}` } },
  }));
  for (const [uri, view] of views) {
    const expected = view.resource.text;
    const result = await client.readResource({ uri });
    const actual = result.contents.find(content => content.uri === uri && typeof content.text === 'string')?.text;
    if (typeof actual !== 'string') throw new Error(`Missing HTML resource: ${uri}`);
    if (hash(actual) !== hash(expected)) throw new Error(`Deployed HTML differs from the local styled build: ${uri}`);
    if (!actual.includes('--bg-canvas: #fdf8f2') || !actual.includes('data:font/woff2;base64,')) {
      throw new Error(`Brand palette or bundled fonts missing: ${uri}`);
    }
    console.log(`${uri}: SHA-256 ${hash(actual)} matches local styled build`);
  }
  console.log('All four deployed UI resources match the styled release; no business records changed.');
} finally { await client.close(); }
