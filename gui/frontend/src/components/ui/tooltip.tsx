import * as React from "react"
import { flushSync } from "react-dom"
import { Tooltip as TooltipPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"
import { usePortalContainer } from "@/lib/portalContainer"

/**
 * shadcn-style wrapper of Radix Tooltip. Unlike upstream shadcn, Tooltip brings a provider
 * only where there is none, as in a plugin's page: the app root (App.tsx) has the one
 * TooltipProvider, so its delay (and the skip delay when moving from one trigger to the next)
 * apply across the whole window. Unit tests get one from src/test/setup.ts.
 */
const Provided = React.createContext(false)

function TooltipProvider({ delayDuration = 500, ...props }: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <Provided value={true}>
      <TooltipPrimitive.Provider data-slot="tooltip-provider" delayDuration={delayDuration} {...props} />
    </Provided>
  )
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const tooltip = <TooltipPrimitive.Root data-slot="tooltip" {...props} />
  return React.use(Provided) ? tooltip : <TooltipProvider>{tooltip}</TooltipProvider>
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/**
 * Where a tooltip goes: the body, or the element in full screen, over which nothing else shows (a
 * page's video player). Not a frame in full screen, which draws its own document only.
 */
function tooltipContainer(): Element | undefined {
  const top = document.fullscreenElement
  return top && !(top instanceof HTMLIFrameElement) ? top : undefined
}

function TooltipContent({ className, sideOffset = 6, alignOffset, collisionPadding, children, ...props }: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  // In a page's dialog over the whole app: that dialog's document (lib/portalContainer.ts).
  const portal = usePortalContainer()
  return (
    <TooltipPrimitive.Portal container={tooltipContainer() ?? portal}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 rounded-lg border bg-popover text-popover-foreground shadow-lg outline-hidden data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

/**
 * The app's short tooltip, as a one-liner: `<Tip label="Close tab"><Button …/></Tip>`.
 * The child stays the element (asChild), so it must take a ref and spread props (shadcn
 * Button, a DOM element, a Radix trigger with asChild). No label: it never opens.
 * Text is xs, wraps at max-w-80 and keeps "\n" line breaks; `maxLines` clamps it. The app root's
 * TooltipProvider sets the delays; `delay` (ms) overrides the open delay for this one, 0 for
 * an instant open (the prompt rail's ticks, where the tooltip is the content).
 *
 * - `whenTruncated` for a label that repeats the trigger's own text: it opens only while
 *   that text is cut short.
 * - A disabled button gets no pointer events: wrap it in a span first (CommandButton).
 * - Around a Radix menu or popover trigger, Tip goes outside it (`<Tip><DropdownMenuTrigger
 *   asChild>…`). Both set `data-state` on the element and the tooltip's wins, so style the
 *   open trigger with `aria-expanded:` rather than `data-[state=open]:`.
 * - It opens on hover and on focus reached by keyboard navigation, not on the focus a
 *   closing menu hands back to its trigger or a dialog gives its first button, not after
 *   a press until the pointer leaves, and not while a nested Tip is hovered (`wanted`).
 * - Escape takes it away and goes on to what is under it (`GivesWayToEscape`).
 */
function Tip({
  label,
  children,
  side = "top",
  align = "center",
  sideOffset,
  whenTruncated = false,
  maxLines,
  delay,
  className,
  ...own
}: {
  label: React.ReactNode
  children: React.ReactElement
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>["side"]
  align?: React.ComponentProps<typeof TooltipPrimitive.Content>["align"]
  sideOffset?: number
  /** Open only while the trigger's text is cut short (truncate, line-clamp, sr-only, in it or inside it): the label then shows what is hidden. */
  whenTruncated?: boolean
  /** Clamp the label to this many lines with an ellipsis (a long text repeated by whenTruncated); absent: unlimited. */
  maxLines?: number
  /** Open delay in ms for this tooltip (0: instant); absent: the provider's. */
  delay?: number
  className?: string
  /** @internal */
  "data-testid"?: string
}) {
  const testId = own["data-testid"]
  const [open, setOpen] = React.useState(false)
  // An Escape took the content away (GivesWayToEscape). Radix still counts the tooltip as open
  // until the pointer or the focus leaves the trigger, so it stays shut until then.
  const [gone, setGone] = React.useState(false)
  const giveWay = React.useCallback(() => { setGone(true) }, [])
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  // A press on the trigger (or inside it) keeps the tooltip shut until the pointer leaves:
  // Radix only cancels an open that is already showing, so one still in its delay would
  // pop up over the menu the press opened (and take its Escape).
  const pressed = React.useRef(false)
  React.useEffect(listenForNavKeys, [])
  // Without a label the trigger stays in place (no remount, focus kept) and never opens.
  const has = label !== null && label !== undefined && label !== false && label !== ""
  return (
    <Tooltip
      open={has && open}
      onOpenChange={(next) => {
        const el = triggerRef.current
        setGone(false)
        setOpen(next && !pressed.current && wanted(el) && (!whenTruncated || truncated(el)))
      }}
      disableHoverableContent
      delayDuration={delay}
    >
      <TooltipTrigger
        asChild
        ref={triggerRef}
        data-tip={has ? "" : undefined}
        onPointerDown={() => {
          pressed.current = true
          setOpen(false)
        }}
        onPointerLeave={() => {
          pressed.current = false
        }}
      >
        {children}
      </TooltipTrigger>
      {has && !gone && (
        <TooltipContent
          side={side}
          align={align}
          sideOffset={sideOffset}
          className={cn("max-w-80 px-2.5 py-1.5 text-body-sm break-words whitespace-pre-line", className)}
          data-testid={testId}
        >
          {maxLines ? (
            <span className="line-clamp-(--tip-lines)" style={{ "--tip-lines": maxLines } as React.CSSProperties} data-testid={testId && `${testId}-clamp`}>
              {label}
            </span>
          ) : (
            label
          )}
          <GivesWayToEscape giveWay={giveWay} />
        </TooltipContent>
      )}
    </Tooltip>
  )
}

/** Radix's event for a change in its stack of layers: each layer then looks again whether it is the topmost. */
const LAYERS_CHANGED = "dismissableLayer.update"

/**
 * A tooltip is the topmost Radix dismissable layer from its opening to the end of its fade out,
 * and only the topmost layer hears Escape: a menu, dialog or popover under a tooltip would stay
 * open. Radix also marks the Escape as handled. So the tooltip goes before Radix hears the key
 * (the window's capture phase is ahead of the document's), and the one Escape the user pressed
 * goes on as if the tooltip had not been there.
 *
 * It must not be sent again later instead: what has the focus hears the key itself, so a second
 * one undoes a second thing, after keys pressed since.
 */
function GivesWayToEscape({ giveWay }: { giveWay: () => void }) {
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      flushSync(giveWay)
      // The layer under it listens from its next render: now, not a frame later.
      flushSync(() => {
        document.dispatchEvent(new CustomEvent(LAYERS_CHANGED))
      })
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [giveWay])
  return null
}

/**
 * Whether a tooltip may open now. Not while a nested trigger (a count in a row with a path
 * tooltip) is hovered: Radix closes other tooltips when one opens, but two whose delays
 * end together both stay open. An open while its trigger does not hold the focus came
 * from the pointer. With the focus, only a hovered trigger or one just reached with a
 * navigation key (Tab, arrows) opens it: not the focus a closing menu hands back to its
 * trigger, or a dialog gives its first button, away from the pointer.
 */
function wanted(el: HTMLElement | null): boolean {
  if (!el) return true
  // A tooltip trigger inside this one is under the pointer: its tooltip, not this one.
  if (el.querySelector("[data-tip]:hover")) return false
  if (!el.contains(document.activeElement)) return true
  if (performance.now() - navKeyAt < 500) return true
  try {
    return el.matches(":hover")
  } catch {
    return true
  }
}

/**
 * Whether the trigger's text is cut short: the trigger or an element inside it clips its
 * content (overflow other than visible: truncate, line-clamp, sr-only) and that content is
 * wider or taller than its box by more than a pixel. An element that does not clip shows
 * all it holds, however far it reaches.
 *
 * The pixel of slack is the page zoom's (lib/zoom.ts): away from 100%
 * WebKit rounds scroll* and client* back to CSS px separately, so text that fits reads a
 * pixel wider and taller than its box (at 110% a Details value: scrollWidth 436 on a
 * clientWidth of 435, scrollHeight 19 on a clientHeight of 18) and the tooltip opened on
 * every value. A cut under a pixel goes without its tooltip.
 */
function truncated(el: HTMLElement | null): boolean {
  if (!el) return true
  return clipsOverflow(el) || Array.from(el.querySelectorAll("*")).some(clipsOverflow)
}

/** The element clips content that overflows its box by more than the zoom's rounding (truncated). */
function clipsOverflow(e: Element): boolean {
  const wide = e.scrollWidth - e.clientWidth > 1
  const tall = e.scrollHeight - e.clientHeight > 1
  if (!wide && !tall) return false
  const style = getComputedStyle(e)
  return (wide && style.overflowX !== "visible") || (tall && style.overflowY !== "visible")
}

const NAV_KEYS = new Set(["Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"])
let navKeyAt = -Infinity
let listening = false

/**
 * Records when a navigation key went down (capture phase, before the focus moves); any
 * other key or a pointer press since then forgets it.
 */
function listenForNavKeys() {
  if (listening || typeof document === "undefined") return
  listening = true
  document.addEventListener(
    "keydown",
    (e) => {
      navKeyAt = NAV_KEYS.has(e.key) ? performance.now() : -Infinity
    },
    true
  )
  document.addEventListener(
    "pointerdown",
    () => {
      navKeyAt = -Infinity
    },
    true
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, Tip }
