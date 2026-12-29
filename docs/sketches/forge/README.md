# Forge

An interactive design reference for organizing related work under Ember. It runs as a standalone HTML file with sample data. The production app and daemon are unchanged.

## Open the sketch

From the repository root with the app’s Bun version and Node 24 installed, run

```sh
bun install --cwd gui/frontend --frozen-lockfile
node docs/sketches/forge/build.mjs
open dist/forge.html
```

The build uses the frontend’s locked dependencies. The generated file includes its styles, scripts, artwork and reference. It needs no server. The output is ignored by Git. Build again after changing the source. The app’s existing GitHub Dark and Light themes are available from the top bar.

## Try the flows

1. **One Ember.** Open Workspace redesign. Click a worker spark, return to the owner, switch to General and type a sentence slowly enough for Ember to visit the composer. Ask about Security patches. Open its linked thread or stay where you are.
2. **Change a role.** Open Faster dictation in Active. Type a draft, choose Promote to Ember and try both promotion choices. Earlier planning, the checkout and your draft stay with the thread. Try the thread menu or /demote to reverse it. The context menu, Find threads and /ember also support promotion.
3. **Move work.** Drag Find stale search results to the Forge heading, then cancel. Drop it on an existing Ember to assign it instead. Return it from the worker menu. Use the arrows on a request in Board to transfer the entire request. The plus assigns another task in any sample project. Follow up sends a clarification to a specific worker.
4. **Make a decision.** Choose Discuss in focus on the sidebar question. Compare layouts, discuss the tradeoffs and inspect Hand back. Only the text you approve goes to the named recipients. Before sending, visit the Sidebar layout worker and propose a change. The handoff must reconcile the new revision. Transfer the request to General and verify the updated destination.
5. **Start a discussion.** Choose Start focus to pose a new question. Pick a request to hold selected workers or keep everyone running. A separate discussion with no workers can close with a decision alone.
6. **Finish or keep going.** Review the group’s board. Pause or resume an assignment. Simulate results for this group, request changes or accept each result. Settle, then reopen. Open groups can remain idle indefinitely.
7. **Preview migration.** Choose Demo → Preview migration. See the existing resident in its old location, then move the same record into Forge as General.
8. **Hand off the design.** Open Design decisions. Search, filter, accept or revise a record. Add a proposal of your own. Export the dated Markdown or save an interactive copy. Reset sample work keeps these design edits.

The editor accepts free text. Replies and progress are scripted. New request and /work followed by an objective explicitly start example work. Simulate results only advances working assignments. No inference, execution, permissions, review publication or schema changes occur.

## Save and hand off

[DESIGN.md](DESIGN.md) holds the initial decisions, state transitions, open choices, current code paths and test plan. It is also embedded in the sketch. The sample Notebook describes simulated work. Design decisions describes the product itself.

The app saves changes in browser storage where available. A new browser, another file path or a restricted frame can have a different store. An exported HTML copy embeds a snapshot and starts its own history. It contains the sample work and any text and drafts you entered. Share the Markdown when the design alone is needed. Browser changes never write back to this checkout.

## Source and checks

- `build.mjs` imports the app components through Vite. `adapter.tsx` supplies local projections for their window, board and selection dependencies. The bundle rejects production stores, generated clients and unexpected extra assets.
- `main.tsx`, `shell.tsx`, `conversation.tsx`, `work.tsx`, `dialogs.tsx`, `controls.tsx` and `forge.css` compose the proposed surfaces. EmberAir, EmberPlace, HeaderSparks, EmberLine, the prompt editor, worker card, menus, palette, pane headers, controls and theme values come from the app.
- `model.ts` holds the coordination rules. `fixture.ts` seeds the scenario. `demo.ts` manages navigation, role-change motion, storage and export. `reference.tsx` renders the editable decision record.
- These files live outside the production frontend. Check them explicitly from the repository root.

```sh
bun check -p docs/sketches/forge
node --test docs/sketches/forge/model.test.mjs
node docs/sketches/forge/build.mjs
```

For interaction checks use the repository’s drive-app setup, copy the built file to `gui/frontend/.playwright/out/forge.html` and open `/.playwright/out/forge.html` on the mock Vite origin in WebKit. Check row movement, only one visible mascot at rest and in flight, narrow layouts, both themes and export with the flows above.
