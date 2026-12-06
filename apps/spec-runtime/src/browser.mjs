import { startGenUiApp } from '@embody/genui/app-runtime';
import { parseGenUiDocument } from '@embody/genui/document';
import { toDocument } from './spec.ts';
import { CONFIG_ELEMENT, literalBindings } from './view.ts';

// The spec and tool names are written into this HTML when the app boots; props carry only rows.
const config = JSON.parse(document.getElementById(CONFIG_ELEMENT).textContent);
void startGenUiApp({
  container: document.querySelector('main'), status: document.querySelector('#connection'),
  readTarget: config.readTarget, readTargets: [config.readTarget], tools: config.tools,
  present: (_target, props) => parseGenUiDocument(toDocument(config.spec, props.rows)),
  bindings: literalBindings,
});
