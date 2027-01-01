import * as React from "react"
import { ContextMenu as ContextMenuPrimitive } from "radix-ui"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { itemLeaveWhileClosing, itemMoveWhileClosing } from "@/components/ui/menuItemLeave"
import { usePortalContainer } from "@/lib/portalContainer"
import { closeFocusWhileAway, openFocusNoted } from "@/components/ui/menuCloseFocus"

const contentClass =
  "z-50 max-h-[var(--radix-context-menu-content-available-height)] min-w-[10rem] overflow-x-hidden overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg cf-menu-fade"

const itemClass =
  "relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-label outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[variant=destructive]:text-cf-error-text data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground"

function ContextMenu({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
}

function ContextMenuContent({ className, alignOffset, collisionPadding, onFocusCapture, onCloseAutoFocus, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  // In a page's dialog over the whole app: that dialog's document (lib/portalContainer.ts).
  const portal = usePortalContainer()
  return (
    <ContextMenuPrimitive.Portal container={portal}>
      <ContextMenuPrimitive.Content data-slot="context-menu-content" className={cn(contentClass, className)} alignOffset={alignOffset} collisionPadding={collisionPadding} onFocusCapture={openFocusNoted(onFocusCapture)} onCloseAutoFocus={closeFocusWhileAway(onCloseAutoFocus)} {...props} />
    </ContextMenuPrimitive.Portal>
  )
}

function ContextMenuItem({ className, variant = "default", onPointerLeave, onPointerMove, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Item> & { variant?: "default" | "destructive" }) {
  return <ContextMenuPrimitive.Item data-slot="context-menu-item" data-variant={variant} className={cn(itemClass, className)} onPointerLeave={itemLeaveWhileClosing(onPointerLeave)} onPointerMove={itemMoveWhileClosing(onPointerMove)} {...props} />
}

function ContextMenuRadioGroup({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>) {
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />
}

/** A one-pick item: a check at the left marks the picked one (its group's value). */
function ContextMenuRadioItem({ className, children, onPointerLeave, onPointerMove, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.RadioItem>) {
  return (
    <ContextMenuPrimitive.RadioItem data-slot="context-menu-radio-item" className={cn(itemClass, "pl-7.5", className)} onPointerLeave={itemLeaveWhileClosing(onPointerLeave)} onPointerMove={itemMoveWhileClosing(onPointerMove)} {...props}>
      <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-3.5" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  )
}

/** An on/off item: a check at the left while it is on (shadcn's checkbox item, drawn as the radio item's check). */
function ContextMenuCheckboxItem({ className, children, onPointerLeave, onPointerMove, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.CheckboxItem>) {
  return (
    <ContextMenuPrimitive.CheckboxItem data-slot="context-menu-checkbox-item" className={cn(itemClass, "pl-7.5", className)} onPointerLeave={itemLeaveWhileClosing(onPointerLeave)} onPointerMove={itemMoveWhileClosing(onPointerMove)} {...props}>
      <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-3.5" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  )
}

function ContextMenuSub({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />
}

/** `chevron={false}` leaves the trailing chevron to the caller (a split item draws it in its own block). */
function ContextMenuSubTrigger({ className, children, chevron = true, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & { chevron?: boolean }) {
  return (
    <ContextMenuPrimitive.SubTrigger data-slot="context-menu-sub-trigger" className={cn(itemClass, "data-[state=open]:bg-accent", className)} {...props}>
      {children}
      {chevron && <ChevronRightIcon className="ml-auto size-4" />}
    </ContextMenuPrimitive.SubTrigger>
  )
}

function ContextMenuSubContent({ className, sideOffset, alignOffset, collisionPadding, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  // In a page's dialog over the whole app: that dialog's document (lib/portalContainer.ts).
  const portal = usePortalContainer()
  return (
    <ContextMenuPrimitive.Portal container={portal}>
      <ContextMenuPrimitive.SubContent
        data-slot="context-menu-sub-content"
        className={cn(contentClass, className)}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  )
}

function ContextMenuLabel({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Label>) {
  return <ContextMenuPrimitive.Label data-slot="context-menu-label" className={cn("px-2 py-1.5 text-caption-sm font-medium", className)} {...props} />
}

function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return <ContextMenuPrimitive.Separator data-slot="context-menu-separator" className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="context-menu-shortcut" className={cn("ml-auto pl-4 text-caption-sm tracking-widest", className)} {...props} />
}

export {
  ContextMenuCheckboxItem,
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
}
