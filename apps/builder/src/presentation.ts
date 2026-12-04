import { parseGenUiDocument, type GenUiDocument, type GenUiNode } from '@embody/genui/document';
import type { GenUiPayloadBinding } from '@embody/genui/payload';
import { previewSchema } from './schemas.js';
import { buttonId, type Row } from './spec.js';

export const PRESS_TARGET = 'preview.press';
export const READ_TARGETS = ['preview.show', 'preview.press'] as const;

/**
 * The draft's view as it will look in chat. Buttons call `preview.press` with fixed values, so
 * pressing one changes a sample row here instead of running the generated app's action.
 */
export function previewDocument(value: unknown): GenUiDocument {
  const { draftId, spec, rows } = previewSchema.parse(value);
  const labels = new Map(spec.entity.fields.map(f => [f.name, f.label]));
  const rowNodes = (row: Row): GenUiNode[] => {
    const nodes: GenUiNode[] = spec.view.shownFields.map(name =>
      ({ version: 1, type: 'keyValue', label: labels.get(name) ?? name, value: row[name] || '—' }));
    if (spec.buttons.length) nodes.push({ version: 1, type: 'actions', actions: spec.buttons.map(button => ({
      id: `${buttonId(button.label)}-${row.id}`, label: button.label,
      effect: `Preview only: set ${button.field} to ${button.value} on this sample`,
      event: { intent: 'invoke', target: PRESS_TARGET, schema: { type: 'object', additionalProperties: false,
        required: ['draftId', 'rowId', 'button'], properties: {
          draftId: { type: 'string', maxLength: 64, enum: [draftId] },
          rowId: { type: 'string', maxLength: 64, enum: [row.id] },
          button: { type: 'string', maxLength: 64, enum: [buttonId(button.label)] } } } },
      disabled: row[button.field] === button.value })) });
    return nodes;
  };
  const typed = rows as Row[];
  const body: GenUiNode = typed.length === 0
    ? { version: 1, type: 'emptyState', text: 'No sample rows yet' }
    : spec.view.kind === 'card'
      ? { version: 1, type: 'stack', children: rowNodes(typed[0]!) }
      : { version: 1, type: 'list', items: typed.map(row => ({ version: 1, type: 'stack', children: rowNodes(row) })) };
  return parseGenUiDocument({ version: 1, root: { version: 1, type: 'section', title: spec.view.title, children: [
    { version: 1, type: 'text', text: `Preview of ${spec.appName} with sample data. Ask: “${spec.previewPrompt}”` },
    body,
  ] } });
}

/** Every button sends only the fixed values written into its schema. */
export function previewBindings(document: GenUiDocument): Readonly<Record<string, GenUiPayloadBinding>> {
  const bindings: Record<string, GenUiPayloadBinding> = {};
  const walk = (node: GenUiNode) => {
    if (node.type === 'actions') for (const action of node.actions) {
      const schema = action.event.schema;
      if (schema.type !== 'object') continue;
      const fields: Record<string, GenUiPayloadBinding> = {};
      for (const key of schema.required) {
        const child = schema.properties[key];
        if (child?.type !== 'string' || child.enum?.length !== 1) throw new Error('Unsupported preview binding');
        fields[key] = { kind: 'literal', value: child.enum[0]! };
      }
      bindings[action.id] = { kind: 'object', fields };
    }
    if ('children' in node) node.children.forEach(walk);
    if (node.type === 'list') node.items.forEach(walk);
  };
  walk(document.root);
  return bindings;
}
