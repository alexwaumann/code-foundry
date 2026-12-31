import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * shadcn's Input (new-york) at the app's density: h-8, px-2.5, text-sm at every width
 * (the stock text-base below `md` is for phones; the window is a desktop app).
 *
 * A one-line field takes a name, a path, a branch or a search, so the Mac checks no spelling in it
 * unless it asks to (`spellCheck`): a correction or prediction it showed would take the first Escape,
 * and the dialog the field is in would not close on it. Prose goes in a Textarea, which keeps them.
 */
function Input({ className, type, spellCheck = false, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      spellCheck={spellCheck}
      autoCorrect={spellCheck ? undefined : "off"}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-body shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-label placeholder:text-cf-placeholder disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30",
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Input }
