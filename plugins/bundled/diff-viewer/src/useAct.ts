import { useCallback, useState } from "react";
import { view, type PageResult } from "@cf/view";

/** Runs an action of Code Foundry's and keeps what went wrong with the last one. Call it from a
 * click or a key press. `act(view.invoke("file.open-in", { path }))` */
export function useAct() {
  const [problem, setProblem] = useState("");
  const act = useCallback(<T,>(asked: Promise<PageResult<T>>) => {
    setProblem("");
    return asked.then((result) => { if (!result.ok) setProblem(result.error); return result; });
  }, []);
  return { act, problem, setProblem };
}

/** The actions on the file itself, for the header. */
export const open = {
  edit: (path: string, line?: number) => view.invoke("file.open", { path, edit: true, ...(line && { line }) }),
  editor: (path: string, line?: number) => view.invoke("file.open-in", { path, ...(line && { line }) }),
  finder: (path: string) => view.invoke("file.open-in", { path, app: "com.apple.finder" }),
};
