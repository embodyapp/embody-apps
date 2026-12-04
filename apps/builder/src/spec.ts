import { z } from "zod";

/**
 * An app spec: one record type, one view, buttons that set a field, sample rows.
 * Agents write this shape; the app never accepts code or markup from them.
 */
export const FieldSchema = z.object({
  name: z.string().describe("lower camelCase identifier, e.g. startDate"),
  label: z.string(),
  type: z.enum(["text", "number", "date", "boolean", "choice"]),
  choices: z.array(z.string()).describe("Allowed values when type is choice, otherwise empty"),
});
export const DraftSchema = z.object({
  appName: z.string().describe("Human name, e.g. Time Off"),
  appId: z.string().describe("lowercase kebab-case, e.g. time-off"),
  description: z.string(),
  entity: z.object({
    name: z.string().describe("singular lower camelCase, e.g. request"),
    fields: z.array(FieldSchema),
  }),
  view: z.object({
    kind: z.enum(["card", "list"]),
    title: z.string(),
    shownFields: z.array(z.string()).describe("Field names shown in the view, in order"),
  }),
  buttons: z.array(
    z.object({
      label: z.string(),
      field: z.string().describe("A choice field this button sets"),
      value: z.string().describe("One of that field's choices"),
    }),
  ),
  samples: z.array(
    z.object({
      values: z.array(z.object({ field: z.string(), value: z.string() })),
    }),
  ),
  previewPrompt: z.string().describe("What a user would type in Claude to bring up this view"),
});
export type Draft = z.infer<typeof DraftSchema>;
export const RowSchema = z.record(z.string(), z.string());
/** A sample row: field values as text plus an `id`. */
export type Row = { id: string } & Record<string, string>;

const camel = /^[a-z][a-zA-Z0-9]{0,40}$/;
const kebab = /^[a-z][a-z0-9-]{1,40}$/;

/** Checks the rules structured output cannot express. Returns human-readable problems. */
export function checkDraft(draft: Draft): string[] {
  const problems: string[] = [];
  const fields = new Map(draft.entity.fields.map((f) => [f.name, f]));
  if (!kebab.test(draft.appId)) problems.push(`App id "${draft.appId}" must be kebab-case.`);
  if (!camel.test(draft.entity.name))
    problems.push(`Record name "${draft.entity.name}" must be camelCase.`);
  if (draft.entity.fields.length === 0) problems.push("The record needs at least one field.");
  if (fields.size !== draft.entity.fields.length) problems.push("Field names must be unique.");
  for (const field of draft.entity.fields) {
    if (!camel.test(field.name) || field.name === "id")
      problems.push(`Field "${field.name}" must be camelCase and not "id".`);
    if (field.type === "choice" && field.choices.length === 0)
      problems.push(`Choice field "${field.name}" has no choices.`);
  }
  for (const name of draft.view.shownFields)
    if (!fields.has(name)) problems.push(`The view shows unknown field "${name}".`);
  for (const button of draft.buttons) {
    const field = fields.get(button.field);
    if (!field || field.type !== "choice")
      problems.push(`Button "${button.label}" must set a choice field.`);
    else if (!field.choices.includes(button.value))
      problems.push(
        `Button "${button.label}" sets "${button.value}", which is not a choice of ${field.name}.`,
      );
  }
  if (draft.samples.length === 0) problems.push("Add at least one sample row.");
  return problems;
}

export const buttonId = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "action";
export function rowsFromSamples(draft: Draft): Row[] {
  return draft.samples.map((sample, index) => ({
    ...Object.fromEntries(sample.values.map((v) => [v.field, v.value])),
    id: `row-${index + 1}`,
  }));
}

export function applyButton(
  draft: Draft,
  rows: readonly Row[],
  rowId: string,
  label: string,
): Row[] {
  const button = draft.buttons.find((b) => buttonId(b.label) === buttonId(label));
  if (!button) return [...rows];
  return rows.map((row) => (row.id === rowId ? { ...row, [button.field]: button.value } : row));
}

const zodType = (type: Draft["entity"]["fields"][number]["type"], choices: readonly string[]) => {
  switch (type) {
    case "number":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "date":
      return "z.iso.date()";
    case "choice":
      return `z.enum([${choices.map((c) => JSON.stringify(c)).join(", ")}])`;
    default:
      return "z.string()";
  }
};

/** Generates a runnable embody.config.ts: one plugin, one entity, one action per button. */
export function toConfig(draft: Draft): string {
  const entity = draft.entity.name;
  const schemaName = `${entity[0]!.toUpperCase()}${entity.slice(1)}Schema`;
  const fields = draft.entity.fields
    .map((f) => {
      const base = zodType(f.type, f.choices);
      const withDefault =
        f.type === "choice" ? `${base}.default(${JSON.stringify(f.choices[0])})` : base;
      return `  ${f.name}: ${withDefault},`;
    })
    .join("\n");
  const indexes = draft.entity.fields
    .filter((f) => f.type === "choice")
    .map((f) => JSON.stringify(f.name));
  const actions = draft.buttons
    .map((b) => {
      const name = buttonId(b.label).replace(/-/g, "_");
      return `        ${name}: define.action({
          description: ${JSON.stringify(`${b.label}: set ${b.field} to ${b.value}`)},
          input: z.object({ id: z.string() }),
          handler: ({ id }, context) =>
            context.entities.${entity}.update(id, { ${b.field}: ${JSON.stringify(b.value)} }),
        }),`;
    })
    .join("\n");
  return `import { definePlugin, z } from "@embody/core";
import { defineApp } from "@embody/host";

export const ${schemaName} = z.object({
${fields}
});

export default defineApp({
  appId: ${JSON.stringify(draft.appId)},
  version: "0.1.0",
  title: ${JSON.stringify(draft.appName)},
  description: ${JSON.stringify(draft.description)},
  plugins: [
    definePlugin(
      {
        id: ${JSON.stringify(draft.appId)},
        version: "0.1.0",
        entities: {
          ${entity}: {
            description: ${JSON.stringify(`${draft.appName} records`)},
            schema: ${schemaName},
            indexes: [${indexes.join(", ")}],
          },
        },
      },
      (define) => ({
        actions: {
${actions}
        },
      }),
    ),
  ],
});
`;
}
