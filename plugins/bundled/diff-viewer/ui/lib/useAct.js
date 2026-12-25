import { useCallback, useState } from "react";
import { view } from "@cf/view";
/** Runs an action of Code Foundry's and keeps what went wrong with the last one. Call it from a
 * click or a key press. `act(view.invoke("file.open-in", { path }))` */
export function useAct() {
    const [problem, setProblem] = useState("");
    const act = useCallback((asked) => {
        setProblem("");
        return asked.then((result) => { if (!result.ok)
            setProblem(result.error); return result; });
    }, []);
    return { act, problem, setProblem };
}
/** The actions on the file itself, for the header. */
export const open = {
    edit: (path, line) => view.invoke("file.open", { path, edit: true, ...(line && { line }) }),
    editor: (path, line) => view.invoke("file.open-in", { path, ...(line && { line }) }),
    finder: (path) => view.invoke("file.open-in", { path, app: "com.apple.finder" }),
};
