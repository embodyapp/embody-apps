# Embody: one customer workstream across CRM, Kanban and chat

All companies, people, evidence and agreements in this dataset are fictional.
Embody is the seller in both apps. CRM owns customer context and buying decisions;
the **Embody · Customer delivery** board owns execution. Maya Chen owns sales,
Noah Levy solutions, Priya Shah engineering and Alex Morgan customer success.

The opening scene is October 29, 2026. Six customers fill the pipeline, with eight
contacts and fourteen delivery cards. Northstar is the main story; Harbor shows an
evaluation and Lumen shows a won deal waiting on onboarding input. Atlas and Cedar
are earlier pipeline, while Beacon is closed lost with no delivery commitment.

## Suggested chat flow

1. **Find the business priority.** “Show me our customer pipeline. Which deal has
   delivery work blocking a decision? Read the linked Kanban cards too.”
   Northstar is at Proposal for a proposed $2,400/month. The synthetic pilot passed,
   but Daniel Brooks has not accepted the EU architecture. Sarah Kim is the buyer.
2. **Move into the work.** “Open Northstar’s EU data-residency card and summarize
   what Priya still needs to resolve, using the customer context from CRM.”
   The checklist, due date, owner and dependency chain are already populated.
3. **Introduce a demo event.** “For this fictional demo, Daniel has now accepted
   the Frankfurt architecture, including backups and subprocessors. Record his
   acceptance in CRM, complete the architecture card and move it to Done. Update
   the proposal follow-up to ask Sarah for her decision.”
4. **Close and hand off.** “For this fictional demo, Sarah has accepted the
   $2,400/month proposal under DEMO-NORTHSTAR-2026-021. Record the accepted terms,
   mark Northstar won in both CRM sales views, complete the proposal card, and
   activate the onboarding handoff for Alex with a November 2 kickoff. Carry the
   customer’s goal, contacts and EU requirements into the handoff.”
5. **Show the whole workstream.** “Give me a customer delivery update from CRM and
   Kanban: what changed for Northstar, what is Harbor waiting on, and what does
   Lumen need from Owen before kickoff?”

Chat reads and invokes each app's native actions through the shared gateway. The
seed establishes shared context and explicit record IDs in both directions; it
does not install automatic CRM-to-Kanban synchronization. The general pipeline
lead and the hosting-sales opportunity are separate records. If a demo uses both
CRM views, ask chat to update both when the buying decision changes. Winning a
hosting-sales opportunity already emits the CRM's native onboarding event;
delivery card changes are explicit chat actions. No emails are sent by this flow.

## Load the data

Start the workspace gateway with `pnpm dev:gateway`, then from the repository root:

```sh
node scripts/seed-cross-app-demo.mjs
```

The script reads ignored local gateway credentials without printing them, writes
through authenticated actions, and verifies both persisted workspace projections.
It leaves existing records in place. Reruns add missing demo records and preserve
edits made during a demo; they do not reset the story. Demo company collisions with
non-demo data fail instead of silently reusing that company.

To load the same fictional dataset into the deployed Cloud Run/Supabase demo:

```sh
node scripts/seed-cross-app-demo.mjs --deployed
```

This mode reads the deployed URL and owner credential from ignored
`apps/gateway/.env`, checks the expected demo URL, and writes through the deployed
gateway. It does not read or modify the local application databases. Use Node 24.

After refreshing the gateway, reconnect the Kanban MCP connection to refresh its
tool catalog and credentials. Open CRM with `crm__pipeline_get_workspace` and the
delivery board with `kanban__tracker_get_workspace`, selecting the seeded board.
