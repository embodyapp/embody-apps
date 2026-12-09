import { expect, test } from 'vitest';
import { cardPatchSchema, cardFields } from './workspace-schema.js';

test('cards default to no priority and accept only P0-P3', () => {
  expect(cardFields.parse({}).priority).toBeNull();
  expect(cardPatchSchema.parse({ priority: 'P1' })).toEqual({ priority: 'P1' });
  expect(cardPatchSchema.parse({ priority: null })).toEqual({ priority: null });
  expect(cardPatchSchema.parse({ title: 'x' })).not.toHaveProperty('priority');
  expect(() => cardPatchSchema.parse({ priority: 'P4' })).toThrow();
});

test('plan, epic and sprint are optional and untouched by unrelated patches', () => {
  expect(cardFields.parse({})).toMatchObject({ plan: '', epic: '', sprint: '' });
  expect(cardPatchSchema.parse({ plan: '1. Ship', epic: ' Billing ', sprint: 'S12' })).toEqual({ plan: '1. Ship', epic: 'Billing', sprint: 'S12' });
  expect(cardPatchSchema.parse({ title: 'x' })).toEqual({ title: 'x' });
  expect(() => cardPatchSchema.parse({ epic: 'x'.repeat(201) })).toThrow();
});

test('blockers can be patched as a list of ids', () => {
  const id = crypto.randomUUID();
  expect(cardPatchSchema.parse({ blockerIds: [id] })).toEqual({ blockerIds: [id] });
  expect(() => cardPatchSchema.parse({ blockerIds: ['nope'] })).toThrow();
});
