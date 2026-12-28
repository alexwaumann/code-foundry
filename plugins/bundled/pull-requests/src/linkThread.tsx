import { DropdownMenuItem, DropdownMenuItemContent as Content, DropdownMenuLabel, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@cf/ui";
import { Check, LoaderCircle } from "@cf/icons";
import { useState } from "react";
import { useResource, view, type PullRequestTarget } from "@cf/view";
import { ended } from "./feedback.js";
import { linksPullRequest, spaceThreads } from "./threads.js";

const tabs = { select: ["currentSpaceId", "spaces.id", "spaces.root"] } as const;
const rows = { select: ["items.id", "items.name", "items.linkedPullRequests"] } as const;

/**
 * This pull request → Link to thread, as the app's own menu had it: the threads with a tab in the
 * space on screen, each by name, ticked when it links the pull request already. Picking an
 * unticked one links it (thread.pr.link with the thread), its row spinning while the menu stays,
 * until the app answers, which it does once the thread shows the link: the menu then closes. A
 * ticked one is inert, as there is no unlink. With no thread tab in the space the item says so and
 * opens nothing. Read only while the ⋯ menu is open, which is when this is drawn.
 */
export function LinkToThread({ target, onLinked, onFailed }: { target: PullRequestTarget; onLinked: () => void; onFailed: (error: string) => void }) {
  const layout = useResource("layout.get", {}, tabs);
  const ids = spaceThreads(layout.data);
  const threads = useResource("thread.list", ids.length ? { thread: ids } : null, rows);
  const [linking, setLinking] = useState("");
  async function link(thread: string) {
    if (linking) return;
    setLinking(thread);
    const result = await view.invoke("thread.pr.link", { ...target, thread });
    setLinking("");
    if (result.ok) onLinked();
    else if (!ended(result)) onFailed(result.error);
  }
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger disabled={!ids.length}>
      <Content title="Link to thread" hint={layout.data && !ids.length ? "No threads open in this space" : undefined} />
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="link-threads">
      <DropdownMenuLabel>Threads open in this space</DropdownMenuLabel>
      {ids.map(id => {
        const thread = threads.data?.items.find(t => t.id === id);
        const linked = linksPullRequest(thread?.linkedPullRequests, target);
        return <DropdownMenuItem key={id} data-thread={id} aria-disabled={linked || !!linking || undefined} aria-busy={linking === id || undefined}
          onSelect={e => { e.preventDefault(); if (!linked) void link(id); }}>
          <span className="thread-name">{thread?.name || id}</span>
          {linking === id ? <LoaderCircle className="spin" aria-hidden /> :
            linked && <><Check className="linked" aria-hidden /><span className="sr-only">Linked</span></>}
        </DropdownMenuItem>;
      })}
    </DropdownMenuSubContent>
  </DropdownMenuSub>;
}
