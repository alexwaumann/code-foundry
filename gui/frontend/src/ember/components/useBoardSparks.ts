import { useLayoutEffect } from "react";
import { isPageVisible } from "@/api/stream";
import { sparkNews, sparksOf } from "@/ember/lib/emberSparks";
import { useEmberStore } from "@/ember/stores/ember";
import type { SparkCrew } from "./rig/crew";

/** Have Ember's sparks follow the board from here on. Once for the window's one crew. */
export function useBoardSparks(crew: SparkCrew) {
  useLayoutEffect(() => {
    crew.show(sparksOf(useEmberStore.getState().board));
    return useEmberStore.subscribe((now, before) => {
      if (now.board === before.board) return;
      // What happened while no one was looking is not news either.
      crew.show(sparksOf(now.board), isPageVisible() ? sparkNews(before, now) : null);
    });
  }, [crew]);
}
