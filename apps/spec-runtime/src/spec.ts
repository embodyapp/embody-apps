import { z } from "zod";
import type { GenUiActionEvent, GenUiDocument, GenUiNode } from "@embody/genui/document";

/**
 * The builder's whole state: one record type, one view, buttons that set a field, sample rows.
 * Claude makes the design decisions (field roles, status colours, layout, button styles) as data;
 * the renderer below turns them into a GenUI document. The page never accepts code or markup.
 */
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export const ChoiceSchema = z.object({
  value: z.string().describe("Stored value, lower case, e.g. confirmed"),
  label: z.string().describe("Shown to people, e.g. Confirmed"),
  tone: z
    .enum(TONES)
    .describe("Status colour: success = done/good, warning = needs attention, danger = failed/cancelled, info = in progress, neutral = not started"),
});
export const FieldSchema = z.object({
  name: z.string().describe("lower camelCase identifier, e.g. startTime"),
  label: z.string(),
  type: z.enum(["text", "number", "money", "date", "time", "dateTime", "boolean", "choice"]),
  choices: z.array(ChoiceSchema).describe("Allowed values when type is choice, otherwise empty"),
  role: z
    .enum(["title", "subtitle", "status", "detail", "hidden"])
    .describe(
      "title: the record's name (bold first line). subtitle: short facts joined on the second line. status: the one choice field shown as a coloured pill. detail: label/value rows under it. hidden: stored but not shown.",
    ),
});
export const ButtonSchema = z.object({
  label: z.string().describe("Verb first, e.g. Confirm, Mark completed"),
  field: z.string().describe("A choice field this button sets"),
  value: z.string().describe("One of that field's choice values"),
  style: z
    .enum(["primary", "secondary", "destructive"])
    .describe("primary: the main next step (at most one). destructive: cancels or rejects. secondary: everything else."),
  showWhen: z
    .array(z.string())
    .describe("Choice values of the same field for which the button appears. Empty means whenever the field is not already that value."),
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
    kind: z.enum(["card", "list"]).describe("card: one record in detail. list: several records, compact."),
    title: z.string(),
    groupBy: z
      .string()
      .describe("Field name to group a list by (a date or choice field), or empty for no groups"),
  }),
  buttons: z.array(ButtonSchema),
  samples: z.array(
    z.object({
      values: z.array(z.object({ field: z.string(), value: z.string() })),
    }),
  ),
  previewPrompt: z.string().describe("What a user would type in Claude to bring up this view"),
});
export const BuilderReplySchema = z.object({
  reply: z.string().describe("One or two plain sentences on what changed"),
  draft: DraftSchema,
});
export type Draft = z.infer<typeof DraftSchema>;
export type Field = Draft["entity"]["fields"][number];
export type Button = Draft["buttons"][number];
export const RowSchema = z.record(z.string(), z.string());
/** A sample row: field values as text plus an `id`. */
export type Row = { id: string } & Record<string, string>;

const camel = /^[a-z][a-zA-Z0-9]{0,40}$/;
const kebab = /^[a-z][a-z0-9-]{1,40}$/;

/** Checks the rules structured output cannot express, including basic design rules. */
export function checkDraft(draft: Draft): string[] {
  const problems: string[] = [];
  const fields = new Map(draft.entity.fields.map((f) => [f.name, f]));
  const withRole = (role: Field["role"]) => draft.entity.fields.filter((f) => f.role === role);
  if (!kebab.test(draft.appId)) problems.push(`App id "${draft.appId}" must be kebab-case.`);
  if (!camel.test(draft.entity.name))
    problems.push(`Record name "${draft.entity.name}" must be camelCase.`);
  if (draft.entity.fields.length === 0) problems.push("The record needs at least one field.");
  if (fields.size !== draft.entity.fields.length) problems.push("Field names must be unique.");
  for (const field of draft.entity.fields) {
    if (!camel.test(field.name) || field.name === "id")
      problems.push(`Field "${field.name}" must be camelCase and not "id".`);
    if (field.type === "choice") {
      if (field.choices.length === 0) problems.push(`Choice field "${field.name}" has no choices.`);
      if (new Set(field.choices.map((c) => c.value)).size !== field.choices.length)
        problems.push(`Choice field "${field.name}" repeats a value.`);
    } else if (field.choices.length)
      problems.push(`Only choice fields have choices; "${field.name}" is ${field.type}.`);
  }
  // Design rules: one clear name, one status pill, a short second line.
  if (withRole("title").length === 0) problems.push("Give one field the title role.");
  if (withRole("title").length > 2) problems.push("Use at most two title fields.");
  if (withRole("status").length > 1) problems.push("Only one field can be the status.");
  for (const field of withRole("status"))
    if (field.type !== "choice") problems.push(`Status field "${field.name}" must be a choice.`);
  if (withRole("subtitle").length > 3) problems.push("Use at most three subtitle fields.");
  if (withRole("detail").length > (draft.view.kind === "list" ? 2 : 6))
    problems.push(
      `Use at most ${draft.view.kind === "list" ? 2 : 6} detail fields in a ${draft.view.kind} view.`,
    );
  if (draft.view.groupBy) {
    const group = fields.get(draft.view.groupBy);
    if (!group) problems.push(`The view groups by unknown field "${draft.view.groupBy}".`);
    else if (!["date", "choice"].includes(group.type))
      problems.push(`Group by a date or choice field, not "${group.name}".`);
    if (draft.view.kind === "card") problems.push("Only list views can be grouped.");
  }
  for (const button of draft.buttons) {
    const field = fields.get(button.field);
    const values = field?.choices.map((c) => c.value) ?? [];
    if (!field || field.type !== "choice")
      problems.push(`Button "${button.label}" must set a choice field.`);
    else if (!values.includes(button.value))
      problems.push(
        `Button "${button.label}" sets "${button.value}", which is not a choice of ${field.name}.`,
      );
    for (const value of button.showWhen)
      if (field && !values.includes(value))
        problems.push(`Button "${button.label}" shows when "${value}", which is not a choice.`);
  }
  if (draft.buttons.filter((b) => b.style === "primary").length > 1)
    problems.push("Only one button can be primary.");
  if (draft.samples.length === 0) problems.push("Add at least one sample row.");
  for (const [index, sample] of draft.samples.entries())
    for (const { field: name, value } of sample.values) {
      const field = fields.get(name);
      if (field?.type === "choice" && !field.choices.some((c) => c.value === value))
        problems.push(`Sample ${index + 1} sets ${name} to "${value}", which is not a choice.`);
    }
  return problems;
}

export const buttonId = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "action";
const namespace = (draft: Draft) => draft.appId.replace(/[^a-z0-9-]/g, "");
/** Matches the generated app: plugin id = app id, so a button runs `<app-id>.<button>`. */
export const actionTarget = (draft: Draft, label: string) =>
  `${namespace(draft)}.${buttonId(label).replace(/-/g, "_")}`;
/** Generated CRUD read tool shown in the preview chat, e.g. `time-off.request.get`. */
export const readTool = (draft: Draft) =>
  `${namespace(draft)}.${draft.entity.name}.${draft.view.kind === "card" ? "get" : "list"}`;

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

/** Buttons that make sense for this row: hidden (not greyed out) when they would do nothing. */
export function visibleButtons(draft: Draft, row: Row): Button[] {
  return draft.buttons.filter(
    (b) =>
      row[b.field] !== b.value && (b.showWhen.length === 0 || b.showWhen.includes(row[b.field] ?? "")),
  );
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const timeFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});
function formatTime(value: string): string {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(value.trim());
  if (!match) return value;
  let hours = Number(match[1]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  if (hours > 23) return value;
  return timeFormat.format(Date.UTC(2000, 0, 1, hours, Number(match[2])));
}

/** People-friendly display of a stored value; unparseable values are shown as they are. */
export function formatValue(field: Field | undefined, raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!field || value === "") return value;
  switch (field.type) {
    case "choice":
      return field.choices.find((c) => c.value === value)?.label ?? value;
    case "boolean":
      return /^(true|yes|1)$/i.test(value) ? "Yes" : /^(false|no|0)$/i.test(value) ? "No" : value;
    case "number": {
      const number = Number(value.replace(/,/g, ""));
      return Number.isFinite(number) ? number.toLocaleString("en-US") : value;
    }
    case "money": {
      const number = Number(value.replace(/[$,\s]/g, ""));
      return Number.isFinite(number)
        ? number.toLocaleString("en-US", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: Number.isInteger(number) ? 0 : 2,
          })
        : value;
    }
    case "date": {
      const time = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
      return /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(time) ? dateFormat.format(time) : value;
    }
    case "time":
      return formatTime(value);
    case "dateTime": {
      const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/.exec(value);
      return match
        ? `${formatValue({ ...field, type: "date" }, match[1])} · ${formatTime(match[2]!)}`
        : value;
    }
    default:
      return value;
  }
}

/** How a button press is sent: the console calls the generated action; the Builder app previews. */
export type ButtonEvent = (button: Button, row: Row) => GenUiActionEvent;
export const generatedActionEvent =
  (draft: Draft): ButtonEvent =>
  (button, row) => ({
    intent: "invoke",
    target: actionTarget(draft, button.label),
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: { id: { type: "string", maxLength: 64, enum: [row.id] } },
    },
  });

function itemNode(draft: Draft, row: Row, event: ButtonEvent): GenUiNode {
  // The group header already shows the grouped field, so items don't repeat it.
  const grouped = draft.view.kind === "list" ? draft.view.groupBy : "";
  const fields = draft.entity.fields.filter((f) => f.name !== grouped || f.role === "title");
  const show = (f: Field) => formatValue(f, row[f.name]);
  const title =
    fields
      .filter((f) => f.role === "title")
      .map(show)
      .filter(Boolean)
      .join(" ") || "Untitled";
  const subtitle = fields
    .filter((f) => f.role === "subtitle")
    .map(show)
    .filter(Boolean)
    .join(" · ");
  const statusField = fields.find((f) => f.role === "status");
  const status = statusField?.choices.find((c) => c.value === row[statusField.name]);
  const children: GenUiNode[] = fields
    .filter((f) => f.role === "detail" && show(f))
    .map((f) => ({ version: 1, type: "keyValue", label: f.label, value: show(f) }));
  const buttons = visibleButtons(draft, row);
  if (buttons.length)
    children.push({
      version: 1,
      type: "actions",
      // Primary first, destructive last, so the main next step is always where the eye lands.
      actions: [...buttons]
        .sort((a, b) => rank(a.style) - rank(b.style))
        .map((button) => ({
          id: `${buttonId(button.label)}-${row.id}`,
          label: button.label,
          effect: `Set ${button.field} to ${formatValue(
            fields.find((f) => f.name === button.field),
            button.value,
          )}`,
          event: event(button, row),
          variant: button.style,
        })),
    });
  return {
    version: 1,
    type: "item",
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(status ? { badge: { text: status.label, tone: status.tone } } : {}),
    children,
  };
}
const rank = (style: Button["style"]) =>
  style === "primary" ? 0 : style === "secondary" ? 1 : 2;

/** Standard GenUI document for the current draft and rows (a card shows the first row). */
export function toDocument(
  draft: Draft,
  rows: readonly Row[],
  event: ButtonEvent = generatedActionEvent(draft),
  intro: GenUiNode[] = [],
): GenUiDocument {
  const section = (children: GenUiNode[]): GenUiDocument => ({
    version: 1,
    root: { version: 1, type: "section", title: draft.view.title, children: [...intro, ...children] },
  });
  if (rows.length === 0) return section([{ version: 1, type: "emptyState", text: "Nothing here yet" }]);
  if (draft.view.kind === "card") return section([itemNode(draft, rows[0]!, event)]);
  const list = (items: readonly Row[]): GenUiNode => ({
    version: 1,
    type: "list",
    items: items.map((row) => itemNode(draft, row, event)),
  });
  const group = draft.entity.fields.find((f) => f.name === draft.view.groupBy);
  if (!group) return section([list(rows)]);
  // Dates in calendar order; choices in the order they are declared.
  const order = (value: string) =>
    group.type === "choice" ? String(group.choices.findIndex((c) => c.value === value)).padStart(4, "0") : value;
  const keys = [...new Set(rows.map((row) => row[group.name] ?? ""))].sort((a, b) =>
    order(a).localeCompare(order(b)),
  );
  return section(
    keys.map((key) => ({
      version: 1,
      type: "section",
      title: formatValue(group, key) || `No ${group.label.toLowerCase()}`,
      children: [list(rows.filter((row) => (row[group.name] ?? "") === key))],
    })),
  );
}

const zodType = (field: Field) => {
  switch (field.type) {
    case "number":
    case "money":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "date":
      return "z.iso.date()";
    case "time":
      return "z.iso.time()";
    case "dateTime":
      return "z.iso.datetime()";
    case "choice":
      return `z.enum([${field.choices.map((c) => JSON.stringify(c.value)).join(", ")}])`;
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
      const base = zodType(f);
      const withDefault =
        f.type === "choice" ? `${base}.default(${JSON.stringify(f.choices[0]?.value)})` : base;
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
