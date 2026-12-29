import type { ComponentProps, ReactNode } from "react";
import { ChevronRight, CircleCheck, CircleHelp, Ellipsis, Hand, Pause, ClipboardCheck, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { StatusCircle } from "@/components/status/StatusCircle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { state, type Model, type Task } from "./model";
import { open } from "./demo";

export function IconButton({
  icon: Icon,
  label,
  className,
  ...props
}: ComponentProps<typeof Button> & { label: string; icon: LucideIcon }) {
  return (
    <Tip label={label}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        className={cn("size-7 text-cf-text-muted hover:text-cf-text", className)}
        {...props}
      >
        <Icon />
      </Button>
    </Tip>
  );
}
export type Option = { label: string; icon: LucideIcon; run: () => void; hint?: string } | null;
export function Items({ options, context = false }: { options: Option[]; context?: boolean }) {
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator;
  return options.map((o, i) =>
    !o ? (
      <Separator key={i} />
    ) : (
      <Item key={o.label} onSelect={o.run}>
        <o.icon />
        <span>{o.label}</span>
        {o.hint && <span className="ml-auto pl-3 text-caption-sm">{o.hint}</span>}
      </Item>
    ),
  );
}
export function Menu({
  options,
  label,
  children,
  className,
  align = "end",
}: {
  options: Option[];
  label: string;
  children?: ReactNode;
  className?: string;
  align?: "start" | "end";
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={label}
          variant="ghost"
          size={children ? "sm" : "icon-sm"}
          className={cn("h-7 text-cf-text-muted aria-expanded:bg-cf-control-hover", !children && "w-7", className)}
        >
          {children ?? <Ellipsis />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} collisionPadding={8} className="min-w-48">
        <Items options={options} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function RightClick({ children, options }: { children: ReactNode; options: Option[] }) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent collisionPadding={8}>
        <Items options={options} context />
      </ContextMenuContent>
    </ContextMenu>
  );
}
export function Header({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-cf-divider bg-cf-surface-sunken/45 px-3 py-2">
      <div className="min-w-0 text-label">{children}</div>
      {action}
    </div>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
      <CircleCheck className="size-6 text-cf-success-text" />
      <h3 className="text-heading">{title}</h3>
      <div className="max-w-md text-caption">{children}</div>
    </div>
  );
}
const stages = {
  waiting: [CircleHelp, "Needs you", "text-cf-warning-text"],
  review: [ClipboardCheck, "In review", "text-cf-info-text"],
  paused: [Pause, "Paused", "text-cf-text-muted"],
  returned: [Hand, "Returned", "text-cf-text-muted"],
  done: [CircleCheck, "Done", "text-cf-success-text"],
} as const;
export function TaskStatus({ m, task }: { m: Model; task: Task }) {
  const s = state(m, task);
  if (s === "working")
    return (
      <span className="meta text-cf-info-text">
        <StatusCircle tone="working" />
        Working
      </span>
    );
  const [Icon, text, tone] = stages[s];
  return (
    <span className={cn("meta", tone)}>
      <Icon />
      {text}
    </span>
  );
}
export function Jump({ id, children }: { id: string; children: ReactNode }) {
  return (
    <button className="inline-flex min-w-0 max-w-full items-center gap-1 text-cf-link hover:underline" onClick={() => open(id)}>
      <span className="truncate">{children}</span>
      <ChevronRight className="size-3 shrink-0" />
    </button>
  );
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5">
      <span className="text-label">{label}</span>
      {children}
    </label>
  );
}
