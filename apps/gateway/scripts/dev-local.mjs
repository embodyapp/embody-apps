// The local stack, supervised: runs local-stack.mjs (gateway, Kanban, CRM, Admin) and the Admin web
// page, and starts the stack again whenever it exits with code 75: what Admin does after publishing
// a code edit or rolling a code app back, so the new build is what runs. Stop it with Ctrl-C/SIGTERM.
//   node apps/gateway/scripts/dev-local.mjs [--no-web]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RESTART = 75;
let stack;
let stopping = false;
const start = () => {
  stack = spawn(process.execPath, [fileURLToPath(new URL('local-stack.mjs', import.meta.url))], { stdio: 'inherit' });
  stack.on('exit', code => {
    if (stopping) return;
    if (code === RESTART) { console.log('Restarting the local stack with the new build…'); start(); return; }
    console.error(`The local stack stopped (exit ${code})`);
    web?.kill('SIGTERM');
    process.exit(code ?? 1);
  });
};
start();
// The Admin web page; started again if it stops (e.g. its port was still held by a previous run).
let web;
let webStarts = 0;
const startWeb = () => {
  web = spawn('pnpm', ['--filter', '@embody-apps/admin', 'web'], { stdio: 'inherit' });
  web.on('exit', () => { if (!stopping && ++webStarts < 10) setTimeout(startWeb, 2000); });
};
if (!process.argv.includes('--no-web')) startWeb();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  stopping = true;
  web?.kill('SIGTERM');
  if (!stack || stack.exitCode !== null) process.exit(0);
  stack.once('exit', () => process.exit(0));
  stack.kill('SIGTERM');
});
