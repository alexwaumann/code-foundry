import { useEffect, useState } from "react";
import { Check, type IconComponent } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { copyText } from "@cf/view";

/** With `disabled` it does nothing, and its tip can still say why: a disabled button would never show one. */
export function IconButton({ icon: Icon, label, pressed, disabled, onClick }: { icon: IconComponent; label: string; pressed?: boolean; disabled?: boolean; onClick: () => void }) {
  return <Tip label={label}><Button variant="ghost" size="icon-xs" className="icon" aria-label={label} aria-pressed={pressed} aria-disabled={disabled}
    onClick={disabled ? undefined : onClick}><Icon /></Button></Tip>;
}

/** `text` may be made when it is pressed. */
export function CopyButton({ icon, label, text }: { icon: IconComponent; label: string; text: string | (() => string) }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const back = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(back);
  }, [copied]);
  return <IconButton icon={copied ? Check : icon} label={copied ? "Copied" : label} onClick={() => void copyText(typeof text === "string" ? text : text()).then(setCopied)} />;
}
