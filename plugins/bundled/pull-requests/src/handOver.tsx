import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuItemContent as Content, DropdownMenuTrigger } from "@cf/ui";
import { ChevronDown } from "@cf/icons";
import { useResource, view, type PageResult, type PullRequestTarget, type PullRequestTaskResult, type Work, type WorkPlace } from "@cf/view";
import { toast, type useActions } from "./common.js";
import { askEnded } from "./feedback.js";
import { placeLabel, routeOf, taskTitle, type ClickTask } from "./readiness.js";

type Actions = ReturnType<typeof useActions>;
const names = { select: ["items.id", "items.name"] } as const;

/** The names of the threads that pr.get's work offers, for the task buttons' menus; the id until it has come. */
export function usePlaceNames(work: Work | undefined): (id: string) => string {
  const ids = [...new Set([...work?.fix.places ?? [], ...work?.review.places ?? []].map(p => p.threadId).filter((id): id is string => !!id))];
  const threads = useResource("thread.list", ids.length ? { thread: ids } : null, names);
  return id => threads.data?.items.find(t => t.id === id)?.name || id;
}

/**
 * Hands a task over at once, from the user's click (pr.task): to place, or where pr.get's work
 * says without one. A thread that has this head to review already is opened, and sent nothing. A
 * task that needs a checkout of a repository that no project is a clone of (work.clones) first
 * opens the app's Add Project dialog on it, on the same click, as a page clones nothing: once the
 * user has added it, the task goes on. A toast says where it went, with Open.
 */
export function handOver(target: PullRequestTarget, actions: Actions, kind: ClickTask, work: Work | undefined, place?: WorkPlace, name: (id: string) => string = id => id) {
  const where = place ?? (work && routeOf(kind, work)?.goes);
  if (where?.opens) {
    void actions.run(kind, () => view.invoke("thread.open", { thread: where.threadId! }));
    return;
  }
  const args = { ...target, kind, ...(place && (place.threadId ? { thread: place.threadId } : { new: true })) };
  const clone = kind !== "review" && !where?.threadId ? work?.clones ?? "" : "";
  void actions.run(kind, async (): Promise<PageResult<PullRequestTaskResult | null>> => {
    if (clone) {
      const added = await view.invoke("project.add", { repo: clone, from: "github" }, { ask: true });
      if (!added.ok) {
        if (added.code === "running") toast("Cloning " + clone, "info", { body: "Hand the task over again once it is added." });
        return { ok: false, code: added.code, error: added.error };
      }
    }
    return view.invoke("pr.task", args);
  }, (_message, data) => told(kind, target.number, data, name), askEnded);
}

function told(kind: ClickTask, number: number, data: PullRequestTaskResult | null, name: (id: string) => string) {
  const thread = data?.threadId;
  if (!thread) return;
  const what = "“" + taskTitle(kind, number) + "”";
  if (data.opened) toast("Already reviewed", "info", { body: "“" + name(thread) + "” has this commit to review. Nothing was sent.", thread });
  else if (data.sent) toast("Sent " + what, "success", { body: name(thread) === thread ? undefined : "To “" + name(thread) + "”.", thread });
  else toast("Started " + what, "success", { thread });
}

/**
 * A task's button, which hands it over at once, with a menu beside it of the other places it can
 * go when there are any (pr.get's work).
 */
export function TaskButton({ label, places, disabled, name, onRun }: {
  label: string; places: readonly WorkPlace[]; disabled: boolean; name: (id: string) => string; onRun: (place?: WorkPlace) => void;
}) {
  const button = <button className="control" disabled={disabled} onClick={e => { if (e.detail < 2) onRun(); }}>{label}</button>;
  if (places.length < 2) return button;
  return <span className="split">
    {button}
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="control" disabled={disabled} aria-label="Choose where it goes"><ChevronDown /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8}>
        {places.map(p => <DropdownMenuItem key={p.threadId ?? ""} onSelect={() => onRun(p)}><Content title={placeLabel(p, name)} /></DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </span>;
}
