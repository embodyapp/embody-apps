import { startGenUiApp } from '@embody/genui/app-runtime';
import { previewBindings, previewDocument, READ_TARGETS } from './presentation.js';
void startGenUiApp({
  container: document.querySelector('main'), status: document.querySelector('#connection'),
  readTarget: 'preview.show', readTargets: [...READ_TARGETS],
  tools: { 'preview.show': 'builder__preview_show', 'preview.press': 'builder__preview_press' },
  present: (_target, props) => previewDocument(props), bindings: previewBindings,
});
