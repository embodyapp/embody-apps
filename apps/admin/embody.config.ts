import { createAdminApp } from './src/app.js';

// Standalone config for tooling and tests. Hosted runs call createAdminApp({ platform }) instead.
export default createAdminApp();
export { createAdminApp };
