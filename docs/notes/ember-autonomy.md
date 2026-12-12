# Ember’s decisions and updates

Settings → Ember has two independent choices for the same resident. The sliders
button in “Since you left” opens that page. Both settings persist in the home’s
settings file. The reset arrows restore the defaults. Both keys are user-only, so
a thread, page or plugin cannot change them through the settings commands.

## When to ask

`ember.autonomy` guides choices within the request.

- **Check in early** (`consult`) asks before choosing among reasonable approaches.
  Ember can still handle routine steps.
- **Use judgment** (`balanced`, default) follows established patterns for
  reversible choices and asks when a tradeoff affects the result.
- **Work independently** (`independent`) allows a reversible choice without a
  precedent and asks Ember to explain the assumption and keep unrelated steps moving.

All three tell Ember to surface blockers, costs, scope changes and destructive
actions promptly. The settings never change a permission mode, tool rule,
confirmation or request. Only the existing request controls answer a question
or grant permission. A dismissal, a past approval or silence teaches nothing.

To teach a specific preference, save a private note such as “Flag migration
risks early” in Ember’s Memory. Private notes reach the resident through its
usual fresh-session seed. They guide its wording and timing. Only the explicit
settings control the GUI. No free-form notes go into the settings or Dock.

## When to interrupt

| `ember.interruptions` | Chat and return recap | Dock for an unread Ember reply |
| --- | --- | --- |
| Decisions only (`decisions`) | Request a final summary. Omit routine progress from the recap. | No badge or alert |
| Grouped updates (`grouped`, default) | Report a useful outcome once. Group completed subtasks under their goal. | Badge only |
| Frequent updates (`frequent`) | Report milestones. Show individual changes in the recap. | Badge and alert |

The recap keeps replies, blockers and cancellations. It puts blockers first.
An open parent stays open even when its pieces have finished. The board retains
the detail. Changing the preference redraws the same visit, without a new
checkpoint or any new storage of chat text.

On every preset a live question, permission, plan, trust prompt or budget stop
can badge and alert. Ember and its descendants use **one** Dock slot. A question
can take priority over an unread reply. Passing it up while a worker is still
asking adds no second alert. Worker finishes alone never count. The Dock uses
the thread list and its creator links, including deeper workers outside the
board’s named team. It opens no streams. An unrelated thread linked to a card
keeps its normal rules. A prose question or a blocked board card alone has no
structured prompt signal. A finished resident turn uses the daemon’s unread
status, which can include a timer. The GUI never guesses urgency from text.

Dock settings, window attendance, reconnect baselines and the shared alert
cooldown still apply. Changing settings updates the badge without replaying
past alerts. There is no second notification in the bell. Disabling Ember
removes its slot. The flame, decision strip and request controls stay independent.

## Delivery

The daemon registers a resident-only callback next to the seed refresh.
The runner reads it on delivery, including wakes, and sends fixed guidance
with the first message of a process, after compaction or a reset, and when
the choices change. The item keeps it in the existing memory note, separate
from the user’s text and the shared memory hash. A bare compact command stays
bare. An edit neither interrupts a turn nor forces a fresh session. A turn
already in flight can finish under the old guidance.

Chat timing depends on the model following these instructions. The GUI
implements Dock filtering and recap grouping directly. There is no delayed
message queue, polling timer or automatic inference from how people respond.
