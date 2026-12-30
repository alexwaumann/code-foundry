import type { ReactNode } from "react";
import { Info, type IconComponent } from "@cf/icons";

/** A tab with nothing to draw: what is the matter, and what can be done. */
export function State({ icon: Icon, title, detail, children }: { icon: IconComponent; title: string; detail?: string; children?: ReactNode }) {
  return <div className="state" role="status"><Icon /><h2 className="text-subheading">{title}</h2>
    {detail && <p className="text-caption">{detail}</p>}{children}
  </div>;
}

/** A line over the body: what holds while it shows. What an action did, or why it could not, is a toast (useAct.ts). */
export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice text-caption-sm"><Info />{children}</div>;
}
