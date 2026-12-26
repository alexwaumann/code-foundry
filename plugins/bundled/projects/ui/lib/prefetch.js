import { useEffect, useRef } from "react";
import { view } from "@cf/view";
import { pointerMoved } from "./pointer.js";
/** What a project's page reads that the index does not hold: asked ahead while its row is pointed at or has the cursor. */
function readsOf(project) {
    const a = view.prefetch("worktree.list", { project });
    const b = view.prefetch("action.list", { project });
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
