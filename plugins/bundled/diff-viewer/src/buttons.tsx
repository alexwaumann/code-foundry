import { useEffect, useState } from "react";
import { Check, type IconComponent } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { copyText } from "@cf/view";

export function IconButton({ icon: Icon, label, pressed, onClick }: { icon: IconComponent; label: string; pressed?: boolean; onClick: () => void }) {
  return <Tip label={label}><Button variant="ghost" size="icon-xs" className="icon" aria-label={label} aria-pressed={pressed} onClick={onClick}><Icon /></Button></Tip>;
}

export function CopyButton({ icon, label, text }: { icon: IconComponent; label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const back = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(back);
  }, [copied]);
  return <IconButton icon={copied ? Check : icon} label={copied ? "Copied" : label} onClick={() => void copyText(text).then(setCopied)} />;
}
