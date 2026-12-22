import type { ReactNode } from "react";
import { Info, X, type IconComponent } from "@cf/icons";
import { IconButton } from "./buttons.js";

/** A tab with nothing to draw: what is the matter, and what can be done. */
export function State({ icon: Icon, title, detail, children }: { icon: IconComponent; title: string; detail?: string; children?: ReactNode }) {
  return <div className="state" role="status"><Icon /><h2 className="text-subheading">{title}</h2>
    {detail && <p className="text-caption">{detail}</p>}{children}
  </div>;
}

/** A line over the body. With `onDismiss` the reader can take it away: nothing else ends what it says. */
export function Notice({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return <div className="notice text-caption-sm"><Info />{children}{onDismiss && <IconButton icon={X} label="Dismiss" onClick={onDismiss} />}</div>;
}
