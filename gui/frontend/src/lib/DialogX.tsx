import { useContext } from "react";
import { XIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { DialogRootContext } from "@/lib/dialogFrame";
import { cn } from "@/lib/utils";

/** The × in a dialog's corner, drawn by both hosts when the Dialog says closeButton. It asks to
 * close with the reason "close", through the same path as every other way out. Not a part a caller
 * places: the option draws it. */
export function DialogX() {
  const root = useContext(DialogRootContext);
  return (
    <button
      type="button"
      data-slot="dialog-x"
      aria-label="Close"
      className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "absolute top-3.5 right-3.5 text-cf-text-muted")}
      onClick={() => {
        root?.request("close");
      }}
    >
      <XIcon aria-hidden />
    </button>
  );
}
