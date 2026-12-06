// The spec runtime image's entry point: one shared image becomes any spec app at boot.
// See startSpecServer for the environment it reads.
import { startSpecServer } from './serve.js';

const server = await startSpecServer(process.env, { host: '0.0.0.0' });
console.log(`${server.appId}: ${server.url}`);
const close = () => void server.stop().catch(error => { console.error(error); process.exitCode = 1; });
process.once('SIGINT', close);
process.once('SIGTERM', close);
