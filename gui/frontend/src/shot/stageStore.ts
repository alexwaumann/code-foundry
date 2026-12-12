import { create } from "zustand";
import type { PageCapture, PagePaint } from "@/components/plugin/pageCapture";
import type { ShotTarget } from "./controller";

/** The surface the shot page shows: its watch and target (null between requests). */
interface ShotStage {
  stage: { watchKey: string; target: ShotTarget } | null;
  capture: PageCapture | null;
  paint: PagePaint | null;
}

export const useShotStage = create<ShotStage>(() => ({ stage: null, capture: null, paint: null }));
