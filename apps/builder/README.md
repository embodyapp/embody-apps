# App Builder

Design a small Embody app in chat. The person describes what they want; the agent writes an
app spec, saves it, and shows the person a live preview of the app's view with sample data.
When they are happy, the agent exports a runnable `embody.config.ts`.

An app spec is deliberately small: one record type, one view (a card or a list), buttons that
set a choice field, and sample rows. Agents only write this data shape, never code or markup.

## Plugins

| Plugin | Tools | Notes |
| --- | --- | --- |
| `drafts` | `drafts.save`, generated `drafts.draft.*` CRUD | Every write path must carry a valid spec. Only publishing (not built yet) may mark a draft `deployed`. |
| `preview` | `preview.show`, `preview.press` | Both open the **preview** view. Buttons change the draft's sample rows only. `show` with no input reopens the most recently saved draft. |
| `export` | `export.config` | Read-only. One plugin, one entity, one action per button. |
| `templates` | `templates.list`, `templates.get` | Starter specs: time off, support tickets, purchase approvals. |

## Try it

With the shared gateway running (`pnpm dev:gateway` at the repository root), reconnect the MCP
connection and ask for something like "build me a time off app". The agent should call
`builder__templates_get` or write a spec, `builder__drafts_save`, then `builder__preview_show`.

```sh
pnpm --filter @embody-apps/builder test
```

Not done yet: publishing a draft as a real app, and a view for the draft summary. The preview
view has been checked over MCP (tool metadata, resource, button round trip) but not yet
looked at inside a chat client.
