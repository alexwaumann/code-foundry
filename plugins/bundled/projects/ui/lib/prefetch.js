import { useEffect, useRef } from "react";
import { view } from "@cf/view";
import { ACTION_FIELDS, WORKTREE_FIELDS } from "./data.js";
import { pointerMoved } from "./pointer.js";
/**
 * What a project's page reads that the index does not hold, watched while its row is pointed at or
 * has the cursor: with the fields the page selects, so that the page's own watches are these, and
 * it draws its rows at once when the row is opened (the app keeps a page's watches across the move
 * to another view of the tab). A read ahead would only have the daemon ready for them.
 */
function readsOf(project) {
    const a = view.watch("worktree.list", { project }, () => { }, { select: [...WORKTREE_FIELDS] });
    const b = view.watch("action.list", { project }, () => { }, { select: [...ACTION_FIELDS] });
    return () => {
        a();
        b();
    };
}
/**
 * The index's read-ahead, as the pull requests queue's: a row the pointer rests on or the cursor is
 * on hints its page's reads, and lets go on leave, on another row and on unmount. A pointer move
 * that WebKit makes up after a scroll or a list that grew hints nothing.
 */
export function usePrefetch(cursorProject) {
    const pointer = useRef("");
    const hint = useRef(() => { });
    const scrolling = useRef(0);
    const leave = () => {
        if (pointer.current)
            hint.current();
        pointer.current = "";
    };
    useEffect(() => {
        const scrolled = () => {
            scrolling.current = performance.now() + 150;
            leave();
        };
        window.addEventListener("scroll", scrolled, { passive: true, capture: true });
        return () => {
            window.removeEventListener("scroll", scrolled, { capture: true });
            hint.current();
        };
    }, []);
    useEffect(() => {
        if (!cursorProject)
            return;
        pointer.current = "";
        hint.current();
        hint.current = readsOf(cursorProject);
    }, [cursorProject]);
    return {
        move: (project) => {
            if (pointer.current === project || !pointerMoved() || performance.now() < scrolling.current)
                return;
            pointer.current = project;
            hint.current();
            hint.current = readsOf(project);
        },
        leave,
    };
}
