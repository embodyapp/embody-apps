import { expect, test } from 'vitest';
import { cardPatchSchema, cardFields } from './workspace-schema.js';

test('cards default to no priority and accept only P0-P3', () => {
  expect(cardFields.parse({}).priority).toBeNull();
  expect(cardPatchSchema.parse({ priority: 'P1' })).toEqual({ priority: 'P1' });
  expect(cardPatchSchema.parse({ priority: null })).toEqual({ priority: null });
  expect(cardPatchSchema.parse({ title: 'x' })).not.toHaveProperty('priority');
  expect(() => cardPatchSchema.parse({ priority: 'P4' })).toThrow();
});
