import { view, type PageResult } from "@cf/view";

/**
 * A toast, as the app's own pages give one (notification.post with toast): for a moment, at the
 * app's own time, and in every window of the app. "" says nothing, as when Markdown takes back a
 * link's error.
 */
export function toast(title: string, level: "success" | "error" = "error"): void {
  if (title) void view.invoke("notification.post", { title, level, toast: true });
}

/** Runs an action of Code Foundry's, and says in a toast why it could not. Call it from a click
 * or a key press. `act(view.invoke("file.open-in", { path }))` */
export function act<T>(asked: Promise<PageResult<T>>): Promise<PageResult<T>> {
  return asked.then((result) => { if (!result.ok) toast(result.error); return result; });
}

/** The actions on the file itself, for the header. */
export const open = {
  editor: (path: string, line?: number) => view.invoke("file.open-in", { path, ...(line && { line }) }),
  finder: (path: string) => view.invoke("file.open-in", { path, app: "com.apple.finder" }),
};
