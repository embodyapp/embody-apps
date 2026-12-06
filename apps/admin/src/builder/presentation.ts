import { parseGenUiDocument, type GenUiDocument } from '@embody/genui/document';
import { literalBindings } from '@embody-apps/spec-runtime/view';
import { previewSchema } from './schemas.js';
import { buttonId, toDocument, type Row } from './spec.js';

export const PRESS_TARGET = 'preview.press';
export const READ_TARGETS = ['preview.show', 'preview.press'] as const;

/**
 * The draft's view as it will look in chat. Buttons call `preview.press` with fixed values, so
 * pressing one changes a sample row here instead of running the generated app's action.
 */
export function previewDocument(value: unknown): GenUiDocument {
  const { draftId, spec, rows } = previewSchema.parse(value);
  return parseGenUiDocument(toDocument(spec, rows as Row[], (button, row) => ({
    intent: 'invoke', target: PRESS_TARGET,
    schema: { type: 'object', additionalProperties: false, required: ['draftId', 'rowId', 'button'], properties: {
      draftId: { type: 'string', maxLength: 64, enum: [draftId] },
      rowId: { type: 'string', maxLength: 64, enum: [row.id] },
      button: { type: 'string', maxLength: 64, enum: [buttonId(button.label)] } } },
  })));
}

/** Every button sends only the fixed values written into its schema. */
export const previewBindings = literalBindings;
