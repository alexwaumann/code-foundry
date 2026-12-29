# Forge · Design decisions

Code Foundry is a macOS app for running agents across Git projects and worktrees. This reference explores turning a conversation into a manager of related work. One Ember knows about the work across all those conversations. The prototype runs offline with sample data. It contains no daemon changes, model calls, repository writes or product migration.

Accepted records capture the user's stated direction. Proposed records are design choices to review, including the names, motion, policies and storage details. Accepting a sample worker result has no effect on these records. A revision remains a proposal until someone explicitly accepts it. Use the latest accepted revision as the baseline. Do not treat an acceptance here as permission to merge, deploy or migrate anyone’s data.

Open Main to try the product. Start in Workspace redesign, then visit Faster dictation in Active to try promotion. Demo contains the migration preview, sample worker results, and reset. Export this reference with its dated revisions to hand it to another person or agent. A saved HTML copy also includes the current sample conversations and drafts. Keep it private if you have entered sensitive information. This is a single-user sketch. Copies do not sync.

### Reading this reference

F01–F03 capture the product direction for this exercise. Review F04–F06 for the visual model, F07–F12 for coordination and F13–F15 before implementation. Use Propose decision to add a topic or Propose revision to change an existing one. Saving new text never accepts it. Acceptance adds a dated record. If a proposal supersedes accepted text, Revisions shows which version is still in force. The filters count each topic once by its newest revision.

## F01 · Accepted · Manage a body of work from one thread

The unit you open is a conversation. It can take responsibility for a whole initiative, including follow-ups and auxiliary tasks. The user wants a way to direct multiple agents without supervising every agent conversation individually.

### What this means

- Start with an ordinary planning conversation. When the user promotes it, retain its identity and access to its prior discussion. It can now break down work, delegate, monitor, ask for decisions, verify results and return for direction.
- Support both a bounded redesign and an ongoing stream such as security patches or miscellaneous bugs. A quiet manager with no active tasks remains available indefinitely.
- Keep the conversation useful for general questions, planning and coordination across projects. One repository cannot define the boundary of an initiative.

### Check the outcome

Open a planning thread, promote it, answer one of its workers and continue the original discussion. A follow-up days later should still know the original constraints, the decision made during implementation, and which agent handled each piece.

## F02 · Accepted · Keep one Ember across conversations

The user can have several Ember threads while talking to the same Ember. Each group has its own working context. Ember can inspect the others when the user asks about related work. The mascot should reinforce that continuity.

### Identity and attention

- Give each conversation a local transcript, a working brief and independent progress. Sharing identity should not make a report from the security team appear halfway through a redesign discussion.
- Preserve a shared understanding of the user and their projects. An answer about another group should identify where it came from. Reading another group's status leaves responsibility with its original owner.
- Draw one principal Ember wherever the user is working in a window. Smaller sparks represent workers. They do not represent other Embers.

### Check the outcome

Ask Workspace redesign what Security patches is waiting on. Answer from the security group's current work, then ask about the sidebar again. The original conversation and draft remain available. No worker has received another group's private discussion.

## F03 · Accepted · Track requests independently of threads

A request records what the user wants accomplished. Tasks describe the pieces of work. The thread model and processes are allowed to change while the objective survives. A completed worker run alone does not prove that the user’s request was fulfilled.

### Cases to preserve

- One message can introduce several independent requests. A conversation can explore an idea without creating any. Later messages can refine an existing objective.
- Keep the original ask, constraints, decisions, assignments, outcomes and relevant artifacts connected. A worker may be replaced or reused and the owner may change.
- Show the user what needs them and what can continue. Preserve links to the underlying threads when they want details. A blocked agent and a completed investigation can belong to the same request.

### Check the outcome

Transfer a request with two workers and an outstanding question. Verify that both workers retain their histories and there is still exactly one decision. Completing a task must not silently close sibling work.

## F04 · Proposed · Put Embers in Forge

Use Forge as a persistent sidebar section above Active. Each row is called an Ember. Its title names the work, such as Workspace redesign. There is no required central manager. General is available for unrelated work and has the same standing as the others.

### Sidebar

- The Forge header owns one flame position, the count of open Embers, a plus action and a disclosure. Clicking the name opens the all-work board. The shared Needs you row remains available when the section is folded.
- Each open Ember has a two-line row. The first line holds the title and number of busy, waiting or paused workers. The second shows waiting and working counts, review items or an idle state. A single decision can hold multiple workers, so those counts can differ. Keep rows steady as updates arrive.
- Active retains ordinary threads with project and branch metadata. In focus contains unresolved focused discussions. Return workers via their owner. Settled collects finished groups. An Ember with zero active tasks stays open until explicitly settled.
- Use the real title band, pane header, thread bubbles, button sizes and status colors. Keep working, needs input and settled states legible without color. A narrow window may use a rail or drawer. On the rail, Forge and the attention count remain reachable.

### Where each action goes

- Forge opens the board for all groups. The question count in an Ember opens its own Needs you view. Board and Notebook in the header open scoped views of the same store.
- Click a worker spark or a worker card to inspect that worker. The back arrow returns to the current owner. A question under In focus is a separate, resumable conversation. Opening it never changes a worker's state.
- Use the thread menu, right-click or Find threads (Command K) for actions. A plus beside Forge creates a new group with an optional default project. New thread (Command N) starts in Active. Keep a draft for each thread.
- The demo controls, theme switch, sample data label, simulated reports and Design decisions page are reference tools. They are separate from the product proposal.

### Open choice

Try the language in a sentence. “Promote to Ember” names a role, while “Move to Ember” assigns an existing thread. If users confuse the commands, use “Assign to…” for the latter. Keep those two confirmations distinct even if the final wording changes.

## F05 · Proposed · Promote and demote in place

A role change operates on one stable thread ID. It has no implied permission to implement a brainstorm. A manager can start from a regular thread or from New Ember under Forge.

### Promotion

- Use the header, thread menu, context menu, command palette, /ember or a drop on Forge. During a drag show Promote on the heading and Assign here on an existing Ember. Show the original thread and an editable brief. Promote only saves that scope. Promote and start also submits the reviewed text as a request exactly once. Cancel leaves the thread and draft untouched.
- Apply a role change at a safe turn boundary. If a model is still running, show that the switch is pending or let the user interrupt it explicitly. Persist the change before moving the row. Keep the same selected tab, draft, checkout, history, scroll anchor and existing links.
- Put a transition marker in the timeline. Earlier planning remains accessible. Use the Ember header, spark group, notebook, board, compact worker cards and explicit messages for the new segment. Coordination activity has its own readable history.

### Demotion

Use the thread menu, context menu, palette or /demote. State who will own every outstanding task. Created workers remain linked and report into the ordinary thread. Existing threads adopted from Active return there with their own histories. Resolve a pending review or decision on an adopted thread before releasing it. Directly managed work remains reachable in the board.

Restore ordinary output for subsequent turns. Preserve past Ember messages and private activity under their original visibility rules, including after demotion. Never expose old private material through a newly ordinary thread. Rebuild the model context if necessary to enforce that boundary. Demotion leaves accepted decisions in place.

### Verify

Try both promotion choices, an abandoned confirmation, repeated promotion and a demotion with both kinds of workers. Check that no checkout was duplicated, no agent silently stopped and the user can still reach every unresolved item.

## F06 · Proposed · Give Ember one place to land

Use the existing animation rig and one layer per window. The same character follows attention. Switching from one Ember to another changes the surrounding crew while preserving the principal character.

### Movement

- Outside an Ember chat, rest at Forge. Reserve the same space when the mascot is away and leave glowing coals. Keep the perch outside the scrolling thread list.
- On promotion or entering an Ember, use the existing crouch and leap from the Forge perch to the header. The title travels to its new sidebar position, with an opaque moving surface. The conversation stays in the same pane. When switching between Embers, keep the central pose continuous and update the sparks.
- In a chat, the central figure reflects attention, work or rest. Tap a spark to open that worker. The board remains available when sparks overflow. A working agent's spark and a question indicator must identify the correct thread.
- After sustained typing, use the existing composer landing and send animation if space permits. Keep Ember in the header while a question needs attention. Try typing in General, which has no question. The current typing detector warms up over 900 ms and returns after a four-second pause. A focus discussion, ordinary worker, board or demotion takes the mascot back to Forge. A late worker report should never steal visual focus.
- When a surface disappears mid-flight, retarget the existing figure. The selected pane wins in a split view. Keep the existing app policy for character motion. Honor reduced motion for new list rearrangements and keep every action available without waiting for animation.

### Existing implementation

The relevant code lives under gui/frontend/src/ember/components/place. Reuse EmberPlace, EmberAir, Roamer, the flight and trail, and the rig in components/rig. Use HeaderSparks and EmberSparks for clickable workers. Replace the single resident test with the selected role and active owner. Do not create a new rig for each row.

## F07 · Proposed · Keep routing close to the conversation

Use one resumable coordinating context per Ember. The daemon retains its identity and state while its model process sleeps. There is no requirement for another model invocation to classify each keystroke or message.

### Delivery rules

- Ordinary follow-ups go to the open conversation. Reuse an existing worker for related work. A request chip, worker question, approval, review or explicit reply carries its exact target, including the revision it concerns. A status check elsewhere leaves the current discussion in place.
- Let the coordinator answer from context, read the work index, clarify scope and delegate execution. Expensive research and changes go to workers. Store progress on the board and in activity. Only deliberate messages, questions and results reach the Ember chat.
- For a message covering two requests, link both to the original item and deliver the appropriate instruction to each worker. Ask before acting on a genuinely ambiguous reference. Never infer approval from an old conversation.
- A later steer can invalidate an outgoing message or an action. Check for unprocessed user input before publishing a reply. Have a stale sender reconsider once and keep a durable delivery receipt. Detect an unanswered user turn and allow a recovery attempt. Quiet background wakes need no acknowledgement.
- Queue a worker report against its current assignment. Batch routine developments. Surface blocking questions promptly. Validate the latest task revision before consequential work and signal interruption immediately when a user withdraws permission.

### Concrete routes in this sketch

- Ask across Forge reads a selected group's current work without sending it the current conversation. Try asking “What needs me in Security patches?” in Workspace redesign. The answer links to the source. A project name alone should not silently reroute the next message.
- New request picks both an owning Ember and a starting project. Choosing a different owner leaves the original conversation open with a link. Use the plus on the request to add another task, possibly in a second project.
- Follow up on a request targets a specific existing worker. A clarification does not answer a pending decision, release a pause or approve a result. A free-form conversation stays local. A production coordinator could infer the target when there is only one sensible interpretation.

### Sketch boundary

The editor, role commands, status lookup and task ownership are interactive. Replies are scripted. New request and /work explicitly start sample work. Production should understand intent without requiring a command. The sketch has no concurrent processes, permission grants or real tool calls.

## F08 · Proposed · Separate assigning a thread from transferring work

Dropping on Forge changes the thread's role. Dropping on an Ember assigns that thread to the manager. Moving a request changes ownership of a whole objective and the work that goes with it.

### Assign and release

- Offer Move to Ember in an ordinary thread's menu and Add existing thread in an Ember. Confirm the target, original checkout, and what the receiving manager may read. Keep the thread ID and checkout. Remove its standalone row only after success.
- Leave the creator relationship intact. Track current responsibility separately, disallow cycles and multiple active owners. The adopted thread can return to Active through its menu. Show the difference between adopted and created workers before demotion.
- Direct communication with a worker stays possible. The manager should learn that the user intervened before issuing a conflicting instruction. Protect the worker's original permission and sandbox settings.

### Transfer

Move the request, open questions and related task assignments as one operation. Keep stable IDs, original transcript links and the history of who managed it. Future wakes use the new owner. A focused discussion follows its decision. Show the current recipients again before handoff. Do not transfer unrelated messages or grant permission to act beyond the original scope.

Test transfer while a decision is in focus and while a worker is returning a result. Assign a search investigation from another repository, then release it or demote its manager. Verify that only one group owns the request after each operation.

## F09 · Proposed · Make decisions the unit of attention

Forge → Needs you shows the entire queue. The count in a chat opens that Ember's queue. Group by owner and task, include the relevant request and collapse duplicate blockers into one decision with a list of affected tasks. A worker report awaiting review counts separately.

### What the user sees

- Show the question, reason, recommendation when available, alternatives, affected agents and what can proceed meanwhile. A user-started discussion can begin with an open question and no initial proposal. Offer Answer, Discuss in focus and Decide later. Preserve deferred decisions and show how to retrieve them.
- Multiple tasks may wait on one decision. Resolve it once. Resume only assignments held solely by that decision. A paused worker receives the instruction but stays paused. Independent work continues.
- The Work view answers who owns what and how to inspect, pause or resume a worker. Group tasks under the request. A filtered board and the global board read the same records.
- A result can be accepted or returned for changes to the same worker. Keep a revision and outcome even if the worker later disappears. Acceptance concerns that result alone. A review never authorizes merging or publication.

### Permissions

Run, file access, login and secret prompts must keep their real source and separate authorization flow. Never merge them into a product decision. A stale prompt cannot be answered through a similar new prompt. Avoid wrapping a worker's existing question in another model-generated question. The sketch demonstrates decisions and result reviews only.

## F10 · Proposed · Take a question into focus and hand it back

A focused discussion is an ordinary interactive thread with a link to a decision, its base revision and its current request. A user can work directly with an agent while the Ember manages unrelated work.

### Into focus

- Choose Start focus in any open Ember to raise your own question. Keep it independent or attach it to an open request. All workers continue by default. Select specific working tasks and confirm the count to hold only those tasks. Handing back an independent question records its outcome without launching a worker. Start a separate request if implementation is wanted.
- From chat or the board, choose Discuss in focus. Resume the existing open discussion on a repeated click. Send a minimum brief containing the question, context, alternatives, current constraints, affected work and links to relevant findings.
- Keep the normal editor and detailed replies. The group heading names the owner. Provide a route back without closing the discussion. Keep local drafts distinct. Opening another thread should not accept a proposal, discard the focus or interrupt the other workers.
- Allow deeper comparisons and research. For the sample sidebar decision, compare the two layouts and discuss keyboard behavior. A focus discussion is safe to abandon. Its unanswered question remains on the board.

### Back to the owner

Prepare an editable decision and reason. Prefill from the proposal that started the discussion. Offer focus notes individually and require explicit inclusion. Do not turn a question or hypothetical from the discussion into an instruction. Keep the handoff draft on cancel. Identify the exact recipients and how many agents would resume. Preserve a link to the discussion in the notebook. Workers receive the approved instruction and relevant scope, never the whole private conversation. Cancel leaves the discussion open.

Check the decision ID, base revision, ownership and affected assignments when committing. If a worker proposed a newer version during the conversation, show the change and wait for explicit reconciliation. If the user answered elsewhere, retire the old action. Confirm once, save the outcome, update the board and wake eligible workers. Keep delivery failures visible and retry with the same receipt. A result awaiting review that depends on the changed decision needs verification again. A finished task keeps its historical outcome and requires a new assignment to run again.

### Verify

Begin a focus from Workspace redesign. Open Sidebar layout, propose a new version and come back. Verify the stale draft cannot be sent until reviewed. Transfer the request to General and check that handoff names General. Confirm and inspect both worker threads. The project switcher must remain unaffected.

## F11 · Proposed · Maintain a private, versioned notebook

Store durable knowledge under the user's Code Foundry home, outside project checkouts. Context compaction is a lossy summary of work. The source of a choice must remain inspectable after compaction, app restart, model change or task reassignment.

### Knowledge and authority

- Global memory holds explicit preferences, identity and working conventions. Project knowledge records established facts with a source. A local notebook holds this group's brief, proposals, decisions, research, artifacts and open questions. Local experiments stay local by default.
- A worker can submit evidence and propose a revision. The manager can link or consolidate findings and handle routine, pre-authorized choices. A user decision requires the user's answer. Show proposed, accepted, superseded and earlier unaccepted versions separately. New proposals do not overwrite the last accepted version.
- Every revision records the author, creation time, prior revision, scoped decision, source discussion, rationale, affected tasks and acceptance evidence. Treat accepted revisions as immutable. Editing creates a new proposal. Accepting a change supersedes the earlier accepted version without erasing it.
- Distinguish recall from authority. Corrections and explicit forgetting rules take priority over summaries. Do not silently copy worker claims into shared memory. Private notebook text stays outside plugin or ordinary agent reads except for narrowly granted work context.

### Recovery

On a new context load the current brief, accepted revisions, outstanding questions, open request states and recent local messages. Retrieve longer history as needed with provenance. Test by replacing the model context twice in a row and asking why a choice changed. The answer must point to the original and superseding evidence.

## F12 · Proposed · Settle, reopen or keep going

Settlement is a change to availability. Demotion changes who manages future work. Neither operation should destroy records. A long-lived Ember needs no special ongoing mode.

### Boundaries

- Settle only after open requests have an outcome or another owner. Show what remains, including a worker still returning a result, a pending approval, a focused question or an approved scheduled check. Provide routes to resolve or transfer it. Avoid implicitly cancelling scheduled work.
- Show an editable closing note. Preserve the thread and notebook in Settled, searchable across groups. Reopen the same ID. Reopening alone resumes no workers and launches no old instructions.
- Keep cancellation distinct from settlement. Stopping or interrupting a running task needs an explicit action and acknowledgement. The prototype uses pause, sample result arrival and review. It does not model OS process cancellation.

### Verify

Try settling a busy group. Transfer one request elsewhere, let the remaining simulated workers report, accept their results, then settle and reopen. Check that old results remain closed and transferred work has exactly one owner.

## F13 · Proposed · Migrate the existing Ember to General

Keep the existing private resident conversation as the first Ember in Forge. General is its suggested editable title. A new user without an Ember starts with an empty Forge or creates the first group. An installation with Ember disabled stays disabled.

### Data mapping

- Preserve the thread ID, user item IDs, attached tasks, worker lineage, private memory, draft, layout references and existing links. Map existing request IDs without changing citations. Assign earlier ungrouped chat and work to General without inventing a request per message.
- Preserve review receipts, result versions, decisions, follow-ups, timers, saved artifacts and reset archives. Keep the legacy focus markers readable. Do not fabricate separate historical conversations or infer new approvals from them.
- Keep private resident data protected across role changes. A historical chat segment may carry a stricter read policy than the current thread. If this cannot be guaranteed, disable demotion of legacy Ember until a safe transition is specified.

### Existing records

internal/store/ember/requests.go currently uses the original resident user item ID as the request ID. Its private requests.json groups root task IDs and follow-up or decision item IDs. The messages live in thread_items. Import existing IDs and their links as they stand. Allow future independent request IDs to point to the same source item. Otherwise one user message cannot cleanly start two requests. Preserve ungrouped chat and validate that no task root gets two active owners.

Inventory the current board, private home, memory versions, follow-up book and reset archives before choosing a common transaction boundary. A changed sidebar alone does not alter resident selection, wake routing or read permissions. The migration picture is a before and after rendering of one record. No data is converted by this demo.

### Rollout gate

The preview represents the same resident ID before and after grouping. It performs no upgrade. Before any real migration, agree on the disk model and rollback policy with the user. Implement schema changes in internal/db and once-per-home upgrades in internal/upgrade per docs/ARCHITECTURE.md. Copy affected files, preserve paths, and make interrupted attempts restartable. Verify enabled, disabled, empty, upgraded and reset homes. Retry must never duplicate a General thread or a wake.

## F14 · Proposed · Model ownership explicitly in the daemon

Keep one durable thread identity. Attach a manager role by historical intervals. Keep an assignment's owner separate from the thread that created it. Every user-visible command should read the same resulting snapshot in the GUI, palette, CLI and any explicitly permitted page.

### Minimum records

- Thread role interval with thread ID, role, effective item boundary and access scope. A role change updates capabilities and prompt guidance at a safe boundary. Read old items according to their original visibility.
- Request with independent ID, owner, source item links, objective, state, revision and outcome. Task with request ID, constraints, worker assignment and result receipts. Previous task and worker references remain historical evidence.
- Decision with question, affected tasks and immutable revisions. A focus link carries the base revision, parent request and optional completed handoff receipt. A handoff records the confirmed payload, recipient set and per-recipient delivery state.
- Durable event keyed by source and receipt. Retry should not generate a second worker, answer, notification or publication. Store enough activity to reconstruct the latest status without replaying a model conversation.

### Command and event boundaries

- Promote takes the thread ID, expected role revision, reviewed brief and optional first request with a client operation ID. Commit the new role and optional request together. A retry returns the original result. If the launch fails, keep the request visibly unstarted and offer retry.
- Assignment records the request, task and worker IDs, origin, owner generation, instructions and checkout reference. Transfer compares the expected owner generation, moves the request and invalidates the old wake destination together. Late reports route by assignment ID. A reader of the old chat sees a link to the current owner.
- Answer takes the decision ID, base revision, intended owner, dependency set, approved text, reason, optional focus ID and operation ID. Recheck them under one writer. A mismatch asks for review without waking anyone. Record the acceptance and per-assignment deliveries before waking eligible workers. A duplicate acknowledgement produces no further deliveries.
- Demote checks all outstanding work, records a new role interval and releases eligible adopted threads in one operation. Settle checks that no obligations remain without a live owner. A stale client receives an explanation and a refreshed snapshot.
- Publish a user-visible message only through an explicit send to that conversation. Distinguish an unanswered user turn from a silent background event. Keep reasoning private. Show auditable actions and delivery status in coordination history.

### Current seams to inspect

Read docs/ARCHITECTURE.md first. internal/store/thread owns processes and lineage. internal/store/ember owns the resident, tasks, request file, follow-ups, recall and epoch reseeding. internal/store/request handles approval requests and must remain a separate concept. Define user actions in internal/command. Keep internal/api thin. Inspect proto/codefoundry/v1/ember.proto and the frontend API mapping before extending the board stream.

Audit internal/api/thread_ember_chat.go, internal/api/events_ember_chat.go, internal/pageop/ember_chat_kept.go and internal/store/thread/resident_private.go. Replace checks for one resident ID with a shared policy covering all protected intervals, history search, fork, attachments, event streams and wakes. A demoted conversation cannot pass private material to ordinary tools through model context.

### Window integration

Keep Ember code in gui/frontend/src/ember behind its existing entry points. ThreadPane and the pane header choose ordinary or Ember rendering. Update selectionBridge, sidebar order and keyboard navigation, the collapsed rail, Dock counts, thread search, reply targeting and drafts. Reuse one WatchThread per visible thread, one shared board snapshot with scoped selectors and virtualized long lists. Return from a page write only when its watches can read the result.

## F15 · Proposed · Build and verify in stages

Start with the smallest complete round trip. A convincing demo does not authorize a disk migration or a production implementation. Confirm the open product choices before building on them.

### Suggested order

- First prove role boundaries, private reads, new and existing thread promotion, demotion, explicit communication and the one-mascot transition. Test launch failures, a steer during a role change and demotion with restricted history.
- Then attach stable requests, task assignments, worker reports, review receipts, transfer and release. Confirm provenance and ordering on restart, including a result arriving during transfer.
- Add the decision queue, focus discussion, handoff, revisions, memory recovery and settlement. Decide whether a user needs a checkpoint independent of settlement. Keep destructive actions separate from product decisions.
- Finally rehearse the legacy upgrade on scratch homes. Require user approval before changing live data. Decide the legacy demotion policy, final terminology, which questions block work, and whether to allow simultaneous edits to a proposal.

### Test matrix

Use Go tests for ordering, replay, capability enforcement, privacy and upgrade invariants. Use Vitest for selectors, scopes and display state. Use WebKit for drag, keyboard, mouse and focus, animation geometry, rapid retargeting, sticky controls, multiple visible panes and both themes. Run make gen or make mockgen for the corresponding contract changes, then make check and applicable end-to-end tests. The mock should produce the same observations and refusal codes as the daemon.

### Reference implementation boundaries

The sketch reuses the app's React components, theme palette, prompt editor, worker card, Ember rig, sparks, flight and place selection. Its local data model, simplified shell, scripted work, and browser storage are for evaluation. The product source of truth remains the daemon. This design record is separate from the sample notebooks. Resetting sample work preserves design edits. Export a copy before moving to a different file, browser or machine.
