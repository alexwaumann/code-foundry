import type { ReactNode } from "react";
import { Button, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from "@cf/ui";

export function ActionMenu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="icon-xs" variant="ghost" className="menu-trigger" title={label} aria-label={label}>{icon}</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" aria-label={label} collisionPadding={8} className="pr-actions">{children}</DropdownMenuContent>
  </DropdownMenu>;
}
