# Spec runtime

One app that becomes any Builder spec at boot, so publishing a draft never needs a build.
`createSpecApp(spec?)` takes a spec (object or JSON) or reads `EMBODY_APP_SPEC`, checks it, and
returns an Embody app definition with:

- the spec's entity, typed from its fields, with generated CRUD at `<app>.<entity>Record.*`;
- one action per button (`<app>.<button>`), which sets the field and refuses when the record's
  value is outside the button's `showWhen`;
- a read action, `<app>.<entity>.list` (list view) or `.get` (card view), bound to the standard
  **records** view: it renders `toDocument` and its buttons call the real actions;
- `<app>.seed`, which adds the spec's sample rows only when there are no records. Nothing is
  seeded otherwise.

`src/spec.ts` (the spec format, `checkDraft`, `toDocument`, `toConfig`) and `src/templates.ts`
(the starters) live here and the admin app re-exports them. `src/server.ts` is the container
entry point (`DATABASE_URL` or `DATABASE_FILE`). The view resource is built once
(`scripts/build-view.mjs`); each app writes its spec into it at boot.

See `docs/publish-and-clouds.md`.
