import { Dialog as DialogPrimitive } from "radix-ui"

/**
 * Radix's dialog Content, which a plugin page's DialogContent draws as its dismissable layer only
 * (pagelib/dialog.tsx): a layer in Radix's stack with the selects, menus and dialogs in it. Under a Root
 * that is not modal (page-dialog.tsx). Not a part for pages, so not in @cf/ui (pagelib/ui.test.ts).
 */
export const DismissableDialogLayer = DialogPrimitive.Content
