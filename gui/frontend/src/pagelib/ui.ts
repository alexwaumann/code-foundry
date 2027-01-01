/**
 * /cf/v1/ui.js (`@cf/ui`): every component in components/ui as the app has it, but Dialog, which
 * is the page's own (./dialog.tsx)
 * (components/ui/sonner.tsx brings sonner's toast, the Toaster's other half), plus cn.
 * ui.test.ts fails when a component file is missing here; the pages skill's
 * reference/components.md names every export (internal/skills/pages_test.go, against
 * dist/ui-exports.json).
 */
import "./ui.css";
import { installInputModality } from "@/lib/inputModality";

// The page's last input, as the app tracks its own (App.tsx): where the keyboard goes back after one
// of these menus or dialogs shows a ring only for one who came by keyboard (shell/keyboardReturn.ts).
if (typeof window !== "undefined") installInputModality();

export * from "@/components/ui/badge";
export * from "@/components/ui/button";
export * from "@/components/ui/card";
export * from "@/components/ui/checkbox";
export * from "@/components/ui/collapsible";
export * from "@/components/ui/command";
export * from "@/components/ui/context-menu";
// A page's Dialog is its own: over the whole app, in a window the page opens, with the app's frame
// parts inside (./dialog.tsx).
export * from "./dialog";
// openDialog, with the outlet that it mounts in the page by itself.
export * from "./openDialog";
export * from "@/components/ui/dropdown-menu";
export * from "@/components/ui/hover-card";
export * from "@/components/ui/input";
export * from "@/components/ui/kbd";
export * from "@/components/ui/label";
export * from "@/components/ui/list-box";
export * from "@/components/ui/panel";
export * from "@/components/ui/popover";
export * from "@/components/ui/progress";
export * from "@/components/ui/radio-group";
export * from "@/components/ui/select";
export * from "@/components/ui/separator";
export * from "@/components/ui/skeleton";
export * from "@/components/ui/slider";
export * from "@/components/ui/sonner";
export * from "@/components/ui/switch";
export * from "@/components/ui/table";
export * from "@/components/ui/tabs";
export * from "@/components/ui/textarea";
export * from "@/components/ui/toggle";
export * from "@/components/ui/tooltip";
export { cn } from "@/lib/utils";
