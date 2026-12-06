import { App } from '@modelcontextprotocol/ext-apps';
import { mountWorkspace } from './workspace-ui.js';
const app = new App({ name: 'Kanban workspace', version: '2.0.0' }, {}, { autoResize: true });
void mountWorkspace(app);
