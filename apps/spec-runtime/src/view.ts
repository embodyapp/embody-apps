import type { GenUiDocument, GenUiNode } from "@embody/genui/document";
import type { GenUiPayloadBinding } from "@embody/genui/payload";
import type { Draft } from "./spec.js";

/** What the spec view's HTML needs besides props: the spec and its callable tools. Fixed per app. */
export interface SpecViewConfig {
  readonly spec: Draft;
  readonly readTarget: string;
  /** Callable target → MCP tool name, e.g. `bookings.confirm` → `bookings__bookings_confirm`. */
  readonly tools: Readonly<Record<string, string>>;
}
export const CONFIG_ELEMENT = "spec-app";
export const CONFIG_PLACEHOLDER = "__SPEC_APP_CONFIG__";

/** JSON that is safe inside a `<script type="application/json">` element. */
export const embedJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

/**
 * Every button sends only the fixed values written into its event schema (single-value enums),
 * so a view can never send anything but the row and button it shows.
 */
export function literalBindings(document: GenUiDocument): Readonly<Record<string, GenUiPayloadBinding>> {
  const bindings: Record<string, GenUiPayloadBinding> = {};
  const walk = (node: GenUiNode) => {
    if (node.type === "actions")
      for (const action of node.actions) {
        const schema = action.event.schema;
        if (schema.type !== "object") continue;
        const fields: Record<string, GenUiPayloadBinding> = {};
        for (const key of schema.required) {
          const child = schema.properties[key];
          if (child?.type !== "string" || child.enum?.length !== 1) throw new Error("Unsupported view binding");
          fields[key] = { kind: "literal", value: child.enum[0]! };
        }
        bindings[action.id] = { kind: "object", fields };
      }
    if ("children" in node) node.children.forEach(walk);
    if (node.type === "list") node.items.forEach(walk);
  };
  walk(document.root);
  return bindings;
}
