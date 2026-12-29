import type { ReactNode } from "react";
import { Button, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from "@cf/ui";

/** open and onOpenChange: for a menu that an action closes once it is done, uncontrolled without. */
export function ActionMenu({ label, icon, children, open, onOpenChange }: {
  label: string; icon: ReactNode; children: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  return <DropdownMenu open={open} onOpenChange={onOpenChange}>
    <DropdownMenuTrigger asChild>
      <Button size="icon-xs" variant="ghost" className="menu-trigger" title={label} aria-label={label}>{icon}</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" aria-label={label} collisionPadding={8} className="pr-actions">{children}</DropdownMenuContent>
  </DropdownMenu>;
}
