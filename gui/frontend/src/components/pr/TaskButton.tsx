import { Check } from "lucide-react";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import { openThread } from "@/stores/openThread";
import { runPrTask, taskKey, usePrTasksStore } from "@/stores/prTasks";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { TaskKind } from "@/lib/pr/readiness";
import type { TaskMenu } from "@/lib/pr/reviewRouting";
import { SplitButton } from "./SplitButton";
import type { TaskTarget } from "@/lib/pr/taskRouting";

const targetKey = (t: TaskTarget): string => (t.threadId === null ? "new" : `${t.kind}:${t.threadId}`);

/**
 * A readiness row's thread task, "Fix in this thread" and the like (no icon, agreed): the
 * main part hands the row's issue to the default target, the chevron lists every target
 * with the default checked. `menu` is the row's (taskMenu over the box's taskRouting, or
 * reviewMenu for a review-request row). Runs pr.task (runPrTask), or opens the thread for
 * an "open" target; while pr.task runs the main part spins and is aria-disabled, and a
 * second press sends nothing. The main part names no thread: the daemon sends the task where
 * it says now, which is the default unless that thread went since. A menu item names its own.
 */
export function TaskButton({ kind, verb, prRef, menu }: { kind: TaskKind; verb: string; prRef: PrRef; menu: TaskMenu }) {
  const busy = usePrTasksStore((s) => s.running[taskKey(prRef, kind)] ?? false);
  const label = menu.label;
  const run = (t: TaskTarget, routed = false) => {
    if (t.kind === "open") openThread(t.threadId);
    else void runPrTask(prRef, kind, routed ? null : t);
  };
  return (
    <SplitButton
      label={label}
      tip={label}
      tone="neutral"
      size="xs"
      reason={null}
      busy={busy}
      onRun={() => {
        run(menu.default, true);
      }}
      menuLabel={`${verb} in…`}
      menuClassName="w-64"
      testId={`pr-task-${kind}`}
    >
      {(close) => (
        <>
          <DropdownMenuLabel>{menu.title}</DropdownMenuLabel>
          {menu.items.map(({ target: t, text, hint }) => {
            return (
              <DropdownMenuItem
                key={targetKey(t)}
                data-testid="pr-task-target"
                data-target={t.kind}
                data-default={t === menu.default || undefined}
                onSelect={() => {
                  close();
                  run(t);
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <Tip label={text} whenTruncated>
                    <span className="truncate">{text}</span>
                  </Tip>
                  {hint && <span className="text-caption">{hint}</span>}
                </span>
                {t === menu.default && <Check className="ml-auto" aria-label="Default" />}
              </DropdownMenuItem>
            );
          })}
        </>
      )}
    </SplitButton>
  );
}
