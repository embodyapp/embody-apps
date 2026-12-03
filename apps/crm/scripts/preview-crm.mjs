import { startCrmFixture } from '../browser/fixture.mjs';
const fixture = await startCrmFixture();
console.log(`Disposable CRM preview: ${fixture.url}`);
console.log('Synthetic companies only. Data disappears when this process stops.');
const close = async () => { await fixture.close(); process.exit(0); };
process.once('SIGINT', close); process.once('SIGTERM', close);
