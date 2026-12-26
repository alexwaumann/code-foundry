import { create } from "zustand";
import { ping, type HealthView } from "@/api/health";
import { wakeAllStreams } from "@/api/stream";

export type HealthStatus = "connecting" | "ok" | "error";

interface HealthState {
  status: HealthStatus;
  health: HealthView | null;
  error: string | null;
  refresh: () => Promise<void>;
}

export const useHealthStore = create<HealthState>()((set, get) => ({
  status: "connecting",
  health: null,
  error: null,
  refresh: async () => {
    try {
      const health = await ping();
      const back = get().status !== "ok";
      set({ status: "ok", health, error: null });
      // The daemon answers again: streams waiting out a backoff reconnect now, not when
      // their own timers run out.
      if (back) wakeAllStreams();
    } catch (err) {
      set({ status: "error", error: err instanceof Error ? err.message : String(err) });
    }
  },
}));

/**
 * Calls `lost` when the window loses the daemon it was talking to: it stops answering, or it
 * answers as another process (a restart between two polls). What only that daemon held, such as
 * a page's open question, is gone then. Returns a stop function.
 */
export function onDaemonLost(lost: () => void): () => void {
  return useHealthStore.subscribe((now, before) => {
    const stopped = before.status === "ok" && now.status === "error";
    const replaced = !!before.health && !!now.health && before.health.pid !== now.health.pid;
    if (stopped || replaced) lost();
  });
}

/** Polls HealthService.Ping every intervalMs. Returns a stop function. */
export function startHealthPolling(intervalMs = 2000): () => void {
  const { refresh } = useHealthStore.getState();
  void refresh();
  const id = setInterval(() => void refresh(), intervalMs);
  return () => {
    clearInterval(id);
  };
}
