import type { ComponentProps } from "react";
import { ChartColumn, CircleHelp, Command, Settings } from "lucide-react";
import { CommandButton } from "@/components/command/CommandButton";
import { DaemonStatus } from "@/components/status/DaemonStatus";
import { UpdateIndicator } from "@/components/update/UpdateIndicator";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui";
import { selectSheetOpen, useViewsStore } from "@/stores/views";

/**
 * The bottom of the sidebar, on the sheet: a pending update (when there is one) above
 * the daemon's status, with buttons for the palette, usage, help and settings. The rail
 * (sidebar/rail) reuses the palette, usage and settings buttons.
 *
 * The last button's glyph sits on the sidebar's right edge (the rows' and New thread's
 * edge, a shell gap from the pane): an icon-xs box is 24px (size-6) around a 14px glyph
 * (size-3.5), so it is pushed right by (24 - 14) / 2 = 5px (-mr-1.25), as the toolbar's
 * first button is pulled left. The same rule vertically: the glyphs' bottom lands on the
 * content pane's bottom edge (a shell gap, 12px, above the window's), so the row (h-6)
 * ends 12 - 5 = 7px above it (pb-1.75).
 */
export function SidebarStatus() {
  return (
    <div className="flex shrink-0 flex-col gap-0.5 pt-1 pb-1.75 text-caption-sm" data-testid="sidebar-status">
      <UpdateIndicator />
      <div className="flex h-6 min-w-0 items-center gap-2">
        <DaemonStatus />
        <span className="ml-auto flex shrink-0 items-center">
          <PaletteButton />
          <UsageButton />
          <CommandButton command="help.open" icon={CircleHelp} tooltip="Keyboard Shortcuts and Help" data-testid="status-help" />
          <SettingsButton className="-mr-1.25" />
        </span>
      </div>
    </div>
  );
}

/** How a footer button is laid out: the expanded footer's (its own size) or the rail's (sidebar/rail). */
interface FooterButtonProps {
  className?: string;
  tooltipSide?: ComponentProps<typeof CommandButton>["tooltipSide"];
}

/** The pressed look of a footer button while its page shows. */
const PRESSED = "bg-cf-sidebar-row-selected text-cf-sidebar-foreground hover:bg-cf-sidebar-row-selected dark:hover:bg-cf-sidebar-row-selected";

/** The command palette (palette.open). */
export function PaletteButton({ className, tooltipSide }: FooterButtonProps) {
  return <CommandButton command="palette.open" icon={Command} tooltip="Command Palette" withKey tooltipSide={tooltipSide} className={className} data-testid="status-palette" />;
}

/** The Usage page's tab (usage.open): pressed while it is the focused tab, as the Pull Requests row is selected. */
export function UsageButton({ className, tooltipSide }: FooterButtonProps) {
  const usageOpen = useUiStore((s) => s.selection.kind === "view" && s.selection.name === "usage");
  return (
    <CommandButton
      command="usage.open"
      icon={ChartColumn}
      tooltip="Usage"
      tooltipSide={tooltipSide}
      pressed={usageOpen}
      className={cn(className, usageOpen && PRESSED)}
      data-testid="status-usage"
    />
  );
}

/** A toggle (toggleView "settings"): pressed while the settings sheet (Settings or Themes) shows. */
export function SettingsButton({ className, tooltipSide }: FooterButtonProps) {
  const settingsOpen = useViewsStore(selectSheetOpen);
  return (
    <CommandButton
      command="settings.open"
      icon={Settings}
      tooltip="Settings"
      withKey
      tooltipSide={tooltipSide}
      pressed={settingsOpen}
      className={cn(className, settingsOpen && PRESSED)}
      data-testid="status-settings"
    />
  );
}
