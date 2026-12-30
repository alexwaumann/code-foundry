import { view } from "@cf/view";
/**
 * A toast, as the app's own pages give one (notification.post with toast): for a moment, at the
 * app's own time, and in every window of the app. "" says nothing, as when Markdown takes back a
 * link's error.
 */
export function toast(title, level = "error") {
    if (title)
        void view.invoke("notification.post", { title, level, toast: true });
}
/** Runs an action of Code Foundry's, and says in a toast why it could not. Call it from a click
 * or a key press. `act(view.invoke("file.open-in", { path }))` */
export function act(asked) {
    return asked.then((result) => { if (!result.ok)
        toast(result.error); return result; });
}
/** The actions on the file itself, for the header. */
export const open = {
    editor: (path, line) => view.invoke("file.open-in", { path, ...(line && { line }) }),
    finder: (path) => view.invoke("file.open-in", { path, app: "com.apple.finder" }),
};
