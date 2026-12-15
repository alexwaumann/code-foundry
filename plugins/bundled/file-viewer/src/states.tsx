import type { ReactNode } from "react";
import { Info, type LucideIcon } from "@cf/icons";

/** A tab with nothing to draw: what is the matter, and what can be done. */
export function State({ icon: Icon, title, detail, children }: { icon: LucideIcon; title: string; detail?: string; children?: ReactNode }) {
  return <div className="state" role="status"><Icon /><h2 className="text-subheading">{title}</h2>
    {detail && <p className="text-caption">{detail}</p>}{children}
  </div>;
}

export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice text-caption-sm"><Info />{children}</div>;
}
