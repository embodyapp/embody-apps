// Token-aware local CLI/MCP wrapper; credentials never appear in command arguments.
import { parseEnv } from 'node:util';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const env=parseEnv(await readFile(new URL('../.env',import.meta.url),'utf8'));
const args=process.argv.slice(2);
const owner=args[0]==='--owner';if(owner)args.shift();
const url=process.env.EMBODY_GATEWAY_URL ?? env.EMBODY_GATEWAY_URL;
if(!url)throw new Error('Missing EMBODY_GATEWAY_URL; complete deployment first');
const token=owner?env.DEMO_OWNER_TOKEN:env.DEMO_AGENT_TOKEN;
if(args[0]==='mcp') {
  const {startBridge}=await import('./mcp.mjs');
  await startBridge(url,token);
} else {
const entry=fileURLToPath(new URL('../bin/embody.js',import.meta.resolve('@embody/cli')));
const child=spawn(process.execPath,[entry,...args],{stdio:'inherit',env:{...process.env,EMBODY_GATEWAY_URL:url,EMBODY_TOKEN:token}});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>child.kill(signal));
child.once('exit',(code)=>{process.exitCode=code??1});

}
