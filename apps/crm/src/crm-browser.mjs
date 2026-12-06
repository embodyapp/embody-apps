import { App } from '@modelcontextprotocol/ext-apps';
import { mountCrm } from './crm-ui.js';
const app = new App({ name: 'Minimal CRM', version: '1.0.0' }, {}, { autoResize: true });
void mountCrm(app);
