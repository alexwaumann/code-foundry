import { useRef, useState } from "react";
import { Activity, BookOpen, Ellipsis, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import type { EmberMemoryEntry } from "@/ember/lib/emberMemory";
import { cn } from "@/lib/utils";
import { EmberActivity } from "./EmberActivity";
import { EmberMemory } from "./EmberMemory";
import { EmberRequests } from "./EmberRequests";

type Panel = "requests" | "memory" | "activity";

/**
 * The header's ⋯ menu, left of the flame: Requests, Memory and Activity, which were buttons of
 * their own. Each opens as before (two drawers, a popover under this button); the keyboard comes
 * back to this button when a drawer closes, and to where it was (the composer) when Activity does. A message's Remember opens Memory with its draft (`remember`).
 */
export function EmberMore({ threadId, className, remember, clearRemember }: {
  threadId: string;
  className: string;
  remember: EmberMemoryEntry | null;
  clearRemember: () => void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // What had the keyboard when the menu opened (the composer, its caret): Activity gives it back.
  const before = useRef<HTMLElement | null>(null);
  // An item opens its panel as the menu closes: the panel takes the keyboard, not the menu's button.
  const chosen = useRef(false);
  const show = (p: Panel) => () => {
    chosen.current = true;
    setPanel(p);
  };
  const shown = (p: Panel) => (open: boolean) => { setPanel(open ? p : null); };
  return (
    <>
      <DropdownMenu open={menu} onOpenChange={(open) => {
        if (open) before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
        setMenu(open);
      }}>
        <EmberActivity threadId={threadId} open={panel === "activity"} onOpenChange={shown("activity")}
          returnTo={() => (before.current?.isConnected ? before.current : null)}>
          {(anchor) => (
            <Tip label="More">
              <DropdownMenuTrigger asChild>
                {anchor(
                  <Button ref={button} type="button" variant="ghost" size="xs" aria-label="More" data-testid="ember-more"
                    onMouseDown={(e) => { e.preventDefault(); }}
                    className={cn(className, "data-[state=open]:bg-cf-control-hover data-[state=open]:text-cf-text", panel === "activity" && "bg-cf-control-hover text-cf-text")}>
                    <Ellipsis aria-hidden />
                  </Button>,
                )}
              </DropdownMenuTrigger>
            </Tip>
          )}
        </EmberActivity>
        <DropdownMenuContent align="start" className="min-w-40"
          onCloseAutoFocus={(e) => {
            if (!chosen.current) return;
            chosen.current = false;
            e.preventDefault();
          }}>
          <DropdownMenuItem data-testid="ember-requests" onSelect={show("requests")}><History aria-hidden />Requests</DropdownMenuItem>
          <DropdownMenuItem data-testid="ember-memory" onSelect={show("memory")}><BookOpen aria-hidden />Memory</DropdownMenuItem>
          <DropdownMenuItem data-testid="ember-show-work" onSelect={show("activity")}><Activity aria-hidden />Activity</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <EmberRequests key={`requests:${threadId}`} threadId={threadId} open={panel === "requests"} onOpenChange={shown("requests")} returnTo={button} />
      <EmberMemory key={`memory:${threadId}`} threadId={threadId} open={panel === "memory"} onOpenChange={shown("memory")} returnTo={button}
        initial={remember} clear={clearRemember} />
    </>
  );
}
