import type { ReactNode } from "react";
import { CircleAlert, ExternalLink, RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { runCommand } from "@/stores/commands";

/** A host-made state in place of the page: the MCP card box with a tone border. */
export function StateNotice({ tone, heading, children, action, testId }: { tone: "attention" | "error" | "neutral"; heading: string; children?: ReactNode; action?: ReactNode; testId: string }) {
  const Icon = tone === "error" ? CircleAlert : TriangleAlert;
  return (
    <div
      className={cn("mx-4 mt-3 flex min-w-0 flex-col gap-1 rounded-lg border px-3 pt-2.5 pb-2 @max-[340px]:mx-3", tone === "error" ? "border-cf-error/35" : tone === "attention" ? "border-cf-warning/35" : "border-cf-border")}
      role="status"
      data-testid={testId}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone === "error" ? "text-cf-error-text" : tone === "attention" ? "text-cf-warning-text" : "text-cf-text-muted")} aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className={cn("text-body-sm font-semibold", tone === "error" ? "text-cf-error-text" : tone === "attention" ? "text-cf-warning-text" : "")}>{heading}</p>
          {children && <div className="text-caption-sm break-words">{children}</div>}
        </div>
      </div>
      {action && <div className="pl-5.5">{action}</div>}
    </div>
  );
}

export function RestartButton({ plugin, label }: { plugin: string; label: string }) {
  return (
    <Button variant="ghost" size="xs" className="text-cf-text-muted hover:text-cf-text" onClick={() => void runCommand("plugin.restart", { plugin }, undefined, { inView: true })} data-testid="plugin-restart">
      <RotateCcw aria-hidden />
      Restart {label}
    </Button>
  );
}

/** Where the thing a built-in view shows opens without it: its pull request on GitHub, its file
 * in the editor, its folder in Finder. */
export interface Elsewhere {
  label: string;
  run: () => void;
}

/**
 * In place of a built-in view that cannot show its page: what went wrong in one line, Retry, and
 * where else the thing opens. A built-in has nothing of the app's to fall back to, so this is
 * all the tab has; a plugin's notice offers its restart or its original instead.
 */
export function BuiltInFailure({ heading, reason, retry, elsewhere }: { heading: string; reason: string; retry: () => void; elsewhere: Elsewhere | null }) {
  return (
    <StateNotice
      tone="error"
      heading={heading}
      testId="builtin-failed"
      action={
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="xs" className="text-cf-text-muted hover:text-cf-text" onClick={retry} data-testid="builtin-retry">
            <RotateCcw aria-hidden />
            Retry
          </Button>
          {elsewhere && (
            <Button variant="ghost" size="xs" className="text-cf-text-muted hover:text-cf-text" onClick={elsewhere.run} data-testid="builtin-elsewhere">
              <ExternalLink aria-hidden />
              {elsewhere.label}
            </Button>
          )}
        </div>
      }
    >
      {reason && (
        <Tip label={reason} whenTruncated>
          <p className="truncate select-text" data-testid="builtin-reason">{reason}</p>
        </Tip>
      )}
    </StateNotice>
  );
}
