import { z } from 'zod';
import { buttonId, type Draft, type Field } from './spec.js';

/**
 * What changes between two versions of a published spec app, and what each change means for the
 * records the app already has. Every change is one of:
 *
 * - **safe**: nothing stored changes (labels, roles, tones, the view, buttons, new choice values,
 *   new fields; new fields are empty on existing records);
 * - **a decision**: a removed choice value (records using it need a value to move to) or a removed
 *   field (hide it and keep its data, the default, or delete its data for good);
 * - **refused**: changes stored data can't follow (a field's type, the app or record identity, or
 *   every title the existing records have).
 *
 * Pure: counting records and applying decisions happen in `publish.plan` / `publish.deploy`.
 */
export interface ChoiceOption { readonly value: string; readonly label: string }
export type Decision =
  | { readonly kind: 'remapChoice'; readonly field: string; readonly fieldLabel: string;
      readonly value: string; readonly valueLabel: string;
      /** Values to move records to: listed by both versions, so the live one can read them too. */
      readonly options: readonly ChoiceOption[] }
  | { readonly kind: 'removeField'; readonly field: string; readonly fieldLabel: string; readonly type: Field['type'] };
export interface SpecDiff {
  readonly safe: readonly string[];
  readonly decisions: readonly Decision[];
  readonly refused: readonly string[];
}
/** Fields an earlier version had whose data is still stored (hidden), so a re-added name must match. */
export interface DiffContext { readonly retired?: readonly Field[] }

const typeWords: Record<Field['type'], string> = {
  text: 'text', number: 'a number', money: 'money', date: 'a date', time: 'a time', dateTime: 'a date and time',
  boolean: 'yes/no', choice: 'a choice',
};

export function diffSpecs(base: Draft, next: Draft, context: DiffContext = {}): SpecDiff {
  const safe: string[] = [];
  const decisions: Decision[] = [];
  const refused: string[] = [];
  if (next.appId !== base.appId) refused.push(`The app id stays "${base.appId}" while editing.`);
  if (next.entity.name !== base.entity.name) refused.push(`The record name stays "${base.entity.name}" while editing.`);
  if (next.appName !== base.appName) refused.push(`The app name stays "${base.appName}" while editing.`);
  if (next.description !== base.description) safe.push('Changed the description');
  if (next.previewPrompt !== base.previewPrompt) safe.push('Changed the example prompt');

  const before = new Map(base.entity.fields.map(f => [f.name, f]));
  const after = new Map(next.entity.fields.map(f => [f.name, f]));
  const retired = new Map((context.retired ?? []).map(f => [f.name, f]));
  for (const old of base.entity.fields) {
    const now = after.get(old.name);
    if (!now) {
      decisions.push({ kind: 'removeField', field: old.name, fieldLabel: old.label, type: old.type });
      continue;
    }
    if (now.type !== old.type) {
      refused.push(`"${old.label}" can't change from ${typeWords[old.type]} to ${typeWords[now.type]}: existing records hold ${typeWords[old.type]}. Add a new field instead.`);
      continue;
    }
    if (now.label !== old.label) safe.push(`Renamed "${old.label}" to "${now.label}"`);
    if (now.role !== old.role) safe.push(`"${now.label}" is now shown as ${now.role}`);
    const values = new Map(now.choices.map(c => [c.value, c]));
    const kept = old.choices.filter(c => values.has(c.value)).map(c => ({ value: c.value, label: values.get(c.value)!.label }));
    for (const choice of old.choices) {
      const current = values.get(choice.value);
      if (!current) {
        decisions.push({ kind: 'remapChoice', field: old.name, fieldLabel: now.label, value: choice.value,
          valueLabel: choice.label, options: kept });
        continue;
      }
      if (current.label !== choice.label) safe.push(`Renamed the ${now.label} choice "${choice.label}" to "${current.label}"`);
      if (current.tone !== choice.tone) safe.push(`"${current.label}" is now ${current.tone}`);
    }
    const known = new Set(old.choices.map(c => c.value));
    for (const choice of now.choices)
      if (!known.has(choice.value)) safe.push(`Added "${choice.label}" to ${now.label}`);
  }
  for (const field of next.entity.fields) {
    if (before.has(field.name)) continue;
    const earlier = retired.get(field.name);
    if (earlier && earlier.type !== field.type)
      refused.push(`An earlier version kept ${typeWords[earlier.type]} data under "${field.name}"; give "${field.label}" another name.`);
    else safe.push(earlier ? `Brought back "${field.label}" with its kept data` : `Added the field "${field.label}" (empty on existing records)`);
  }
  if (!next.entity.fields.some(f => f.role === 'title' && before.has(f.name)))
    refused.push('Keep at least one title field the live version has, or existing records would have no name.');

  if (next.view.kind !== base.view.kind) safe.push(`The view is now a ${next.view.kind}`);
  if (next.view.title !== base.view.title) safe.push(`Retitled the view "${next.view.title}"`);
  if (next.view.groupBy !== base.view.groupBy)
    safe.push(next.view.groupBy ? `Grouped the view by ${after.get(next.view.groupBy)?.label ?? next.view.groupBy}` : 'The view is no longer grouped');

  const oldButtons = new Map(base.buttons.map(b => [buttonId(b.label), b]));
  const newButtons = new Map(next.buttons.map(b => [buttonId(b.label), b]));
  for (const [id, button] of newButtons) {
    const old = oldButtons.get(id);
    if (!old) safe.push(`Added the button "${button.label}"`);
    else if (old.field !== button.field || old.value !== button.value || old.style !== button.style
      || old.label !== button.label || old.showWhen.join() !== button.showWhen.join())
      safe.push(`Changed the button "${button.label}"`);
  }
  for (const [id, button] of oldButtons) if (!newButtons.has(id)) safe.push(`Removed the button "${button.label}"`);
  return { safe, decisions, refused };
}

/** The person's answers to a diff's decisions. */
export const AnswersSchema = z.object({
  choices: z.array(z.object({ field: z.string().max(60), value: z.string().max(200), to: z.string().max(200) })).max(100).default([]),
  fields: z.array(z.object({ field: z.string().max(60), action: z.enum(['hide', 'delete']) })).max(100).default([]),
});
export type Answers = z.output<typeof AnswersSchema>;

/** What a new release does to stored records: choice remaps (before the switch) and data it deletes (after). */
export interface RecordMigration {
  readonly remap: readonly { readonly field: string; readonly from: string; readonly to: string }[];
  readonly clear: readonly string[];
}

/** How many existing records each decision affects, from `recordStats` of the live version. */
export interface RecordStats {
  readonly total: number;
  readonly fields: Readonly<Record<string, { readonly filled: number; readonly values: Readonly<Record<string, number>> }>>;
}
export const affected = (stats: RecordStats, decision: Decision) => decision.kind === 'remapChoice'
  ? stats.fields[decision.field]?.values[decision.value] ?? 0
  : stats.fields[decision.field]?.filled ?? 0;

/**
 * Checks answers against a diff and turns them into a migration. A removed choice value that no
 * record uses needs no answer; a removed field defaults to hidden (its data kept).
 */
export function resolveAnswers(diff: SpecDiff, stats: RecordStats, answers: Answers): { problems: string[]; migration: RecordMigration } {
  const problems = [...diff.refused];
  const remap: { field: string; from: string; to: string }[] = [];
  const clear: string[] = [];
  for (const decision of diff.decisions) {
    const count = affected(stats, decision);
    if (decision.kind === 'remapChoice') {
      const answer = answers.choices.find(a => a.field === decision.field && a.value === decision.value);
      if (!answer) {
        if (count > 0) problems.push(`Choose what ${count} record${count === 1 ? '' : 's'} with ${decision.fieldLabel} "${decision.valueLabel}" become.`);
        continue;
      }
      if (!decision.options.some(o => o.value === answer.to)) {
        problems.push(`"${answer.to}" isn't a ${decision.fieldLabel} value both versions have.`);
        continue;
      }
      remap.push({ field: decision.field, from: decision.value, to: answer.to });
    } else {
      const answer = answers.fields.find(a => a.field === decision.field);
      if (answer?.action === 'delete') clear.push(decision.field);
    }
  }
  return { problems, migration: { remap, clear } };
}

/** Why records would not work with `target` (an older version a rollback goes back to). */
export function rollbackProblems(target: Draft, stats: RecordStats): string[] {
  const problems: string[] = [];
  for (const field of target.entity.fields) {
    if (field.type !== 'choice') continue;
    const listed = new Set(field.choices.map(c => c.value));
    for (const [value, count] of Object.entries(stats.fields[field.name]?.values ?? {}))
      if (count > 0 && !listed.has(value))
        problems.push(`${count} record${count === 1 ? ' has' : 's have'} ${field.label} "${value}", which this version doesn't list.`);
  }
  return problems;
}
