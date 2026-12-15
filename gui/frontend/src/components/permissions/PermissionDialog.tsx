import { FileCodeCorner } from "lucide-react";
import type { ReactNode } from "react";
import { DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import type { Permission } from "./permissions";

interface Props {
  heading: ReactNode;
  description: ReactNode;
  rows: Permission[];
  children: ReactNode;
}

export function PermissionDialog({ heading, description, rows, children }: Props) {
  return (
    <DialogContent data-testid="artifact-request"
      className="flex max-h-[80vh] w-[31rem] flex-col overflow-hidden rounded-2xl">
      <div className="min-h-0 overflow-y-auto px-5 pt-5 [overflow-wrap:anywhere]">
        <div className="flex items-center gap-3.5">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-pane border border-cf-highlight/30 bg-cf-highlight-surface text-cf-highlight-text">
            <FileCodeCorner aria-hidden className="size-6" />
          </div>
          <div className="min-w-0">
            <DialogTitle className="text-title">{heading}</DialogTitle>
            <DialogDescription className="mt-1">{description}</DialogDescription>
          </div>
        </div>
        {rows.length > 0 && (
          <ul className="mt-4 divide-y divide-cf-border overflow-hidden rounded-lg border border-cf-border bg-cf-surface">
            {rows.map(({ section, icon: RowIcon, title, detail }, index) => (
              <li key={index}>
                {rows.length > 3 && rows[index - 1]?.section !== section && (
                  <h3 className="border-b border-cf-border bg-cf-surface-raised px-4 py-2 text-overline">{section}</h3>
                )}
                <div className="flex items-center gap-4 px-4 py-3">
                  <RowIcon aria-hidden className="size-5 shrink-0 text-cf-text-muted" />
                  <div className="min-w-0">
                    <div className="text-subheading">{title}</div>
                    <p className="mt-0.5 text-caption">{detail}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="px-5 pt-3 text-caption-sm">Your choice is saved for this artifact. You can change it in Permissions.</p>
      <DialogFooter className="shrink-0 px-5 py-4">{children}</DialogFooter>
    </DialogContent>
  );
}
