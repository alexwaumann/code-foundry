import { FileCodeCorner, Puzzle } from "lucide-react";
import type { ReactNode } from "react";
import { DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { fullControl, type Permission } from "./permissions";

interface Props {
  kind: "plugin" | "artifact";
  heading: ReactNode;
  description: ReactNode;
  context?: ReactNode;
  rows: Permission[];
  children: ReactNode;
}

export function PermissionDialog({ kind, heading, description, context, rows, children }: Props) {
  const artifact = kind === "artifact";
  const Icon = artifact ? FileCodeCorner : Puzzle;
  return (
    <DialogContent data-testid={artifact ? "artifact-request" : "consent-dialog"}
      className="flex max-h-[80vh] w-[31rem] flex-col overflow-hidden rounded-2xl">
      <div className="min-h-0 overflow-y-auto px-5 pt-5 [overflow-wrap:anywhere]">
        <div className="flex items-center gap-3.5">
          <div className={cn("flex size-12 shrink-0 items-center justify-center rounded-pane border",
            artifact ? "border-cf-highlight/30 bg-cf-highlight-surface text-cf-highlight-text"
              : "border-cf-info/30 bg-cf-info-surface text-cf-info-text")}>
            <Icon aria-hidden className="size-6" />
          </div>
          <div className="min-w-0">
            <DialogTitle className="text-title" data-testid={artifact ? undefined : "consent-title"}>{heading}</DialogTitle>
            <DialogDescription className="mt-1">{description}</DialogDescription>
          </div>
        </div>
        {context}
        {rows.length > 0 && (
          <ul className="mt-4 divide-y divide-cf-border overflow-hidden rounded-lg border border-cf-border bg-cf-surface"
            data-testid={artifact ? undefined : "consent-permissions"}>
            {rows.map(({ section, icon: RowIcon, title, detail, code }, index) => (
              <li key={index}>
                {rows.length > 3 && section !== fullControl && rows[index - 1]?.section !== section && (
                  <h3 className="border-b border-cf-border bg-cf-surface-raised px-4 py-2 text-overline">{section}</h3>
                )}
                <div className={cn("flex items-center gap-4 px-4 py-3", section === fullControl && "bg-cf-warning-surface")}>
                  <RowIcon aria-hidden className={cn("size-5 shrink-0", section !== fullControl ? "text-cf-text-muted" : "text-cf-warning-text")} />
                  <div className="min-w-0">
                    <div className={cn("text-subheading", section === fullControl && "text-cf-warning-text")}>{title}</div>
                    <p className="mt-0.5 text-caption">{detail}{code && <> <code className="font-mono text-caption-sm text-cf-text">{code}</code></>}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {artifact && <p className="px-5 pt-3 text-caption-sm">Your choice is saved for this artifact. You can change it in Permissions.</p>}
      <DialogFooter className="shrink-0 px-5 py-4">{children}</DialogFooter>
    </DialogContent>
  );
}
