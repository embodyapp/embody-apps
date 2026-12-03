import { parseGenUiDocument, type GenUiDocument, type GenUiEventSchema, type GenUiNode } from '@embody/genui/document';
import type { GenUiPayloadBinding } from '@embody/genui/payload';
import { workspaceSchema } from './schemas.js';

type Input = Record<string, string | number>;
const section = (title: string, children: unknown[]) => ({ version: 1, type: 'section', title: title.slice(0, 160), children });
const text = (value: string) => ({ version: 1, type: 'text', text: value.slice(0, 4000) });
function read(id: string, label: string, input: Input) {
  const properties: Record<string, GenUiEventSchema> = Object.fromEntries(Object.entries(input).map(([key, value]) => [key,
    typeof value === 'number' ? { type: 'integer', minimum: value, maximum: value } : { type: 'string', maxLength: Math.max(1, value.length), enum: [value] }]));
  return { id, label: label.slice(0, 160), effect: 'Read Trello', event: { intent: 'invoke', target: 'trello.getWorkspace',
    schema: { type: 'object', additionalProperties: false, required: Object.keys(input), properties } } };
}
const actions = (...items: ReturnType<typeof read>[]) => ({ version: 1, type: 'actions', actions: items });

/** Read-only Trello navigation using the existing server action and schema. */
export function createWorkspaceDocument(props: unknown): GenUiDocument {
  const state = workspaceSchema.parse(props);
  const input: Input = { offset: state.offset, limit: state.limit,
    ...(state.board ? { boardId: state.board.id } : {}), ...(state.listId ? { listId: state.listId } : {}) };
  const children: unknown[] = [];
  if (!state.connected) children.push(section('Your boards, together.', [text(state.message)]));
  else if (state.selectedCard) {
    const card = state.selectedCard;
    children.push(actions(read('back-to-board', 'Back to board', input)),
      section(card.name, [text(card.desc || 'No description yet.'),
        text(`List: ${state.lists.find(list => list.id === card.idList)?.name ?? 'Unknown'}`),
        ...(card.labels.length ? [text(card.labels.map(label => label.name || label.color || 'Label').join(' · '))] : []),
        ...(card.due ? [text(`Due ${card.due.slice(0, 10)}${card.dueComplete ? ' · Complete' : ''}`)] : [])]));
  } else if (state.board) {
    children.push(actions(read('all-boards', 'Your boards', { offset: 0, limit: state.limit })),
      section('Lists', [actions(read('all-lists', 'All lists', { boardId: state.board.id, offset: 0, limit: state.limit })),
        ...state.lists.map(list => actions(read(`list-${list.id}`, list.name, { boardId: state.board!.id, listId: list.id, offset: 0, limit: state.limit })))]),
      section('Cards', state.cards.length ? state.cards.map(card => section(card.name, [
        text(state.lists.find(list => list.id === card.idList)?.name ?? ''),
        text(card.desc.slice(0, 180) || 'Open this card for details.'),
        actions(read(`card-${card.id}`, 'Open card', { ...input, cardId: card.id })),
      ])) : [text('No cards in this view yet.')]));
  } else {
    children.push(text('A shared view of the work in Trello.'),
      section('Your boards', state.boards.length ? state.boards.map(board => section(board.name, [
        actions(read(`board-${board.id}`, 'Open board', { boardId: board.id, offset: 0, limit: state.limit })),
      ])) : [text('No open boards to show yet.')]));
  }
  if (state.connected && !state.selectedCard) {
    const nav = [read('refresh', 'Refresh', input)];
    if (state.offset > 0) nav.push(read('previous-page', 'Previous', { ...input, offset: Math.max(0, state.offset - state.limit) }));
    if (state.nextOffset !== null) nav.push(read('next-page', 'Next', { ...input, offset: state.nextOffset }));
    children.push(actions(...nav));
  }
  return parseGenUiDocument({ version: 1, root: section(state.board?.name ?? 'Trello', children) });
}

export function workspaceBindings(document: GenUiDocument): Readonly<Record<string, GenUiPayloadBinding>> {
  const bindings: Record<string, GenUiPayloadBinding> = {};
  function walk(node: GenUiNode) {
    if (node.type === 'actions') for (const action of node.actions) {
      if (action.event.schema.type !== 'object') throw new Error('Invalid Trello navigation schema');
      const fields: Record<string, GenUiPayloadBinding> = {};
      for (const [key, property] of Object.entries(action.event.schema.properties)) {
        if (property.type === 'string' && property.enum?.length === 1) fields[key] = { kind: 'literal', value: property.enum[0]! };
        else if (property.type === 'integer' && property.minimum === property.maximum) fields[key] = { kind: 'literal', value: property.minimum };
        else throw new Error('Trello navigation requires literal arguments');
      }
      bindings[action.id] = { kind: 'object', fields };
    }
    if ('children' in node) node.children.forEach(walk);
    if (node.type === 'list') node.items.forEach(walk);
  }
  walk(document.root);
  return bindings;
}
