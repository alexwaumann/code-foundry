import { useState } from "react";
import { Button } from "@/components/ui/button";
import { startStoppedDaemon } from "@/api/endpoint";
import { useHealthStore } from "@/stores/health";

/**
 * Starts the daemon that `daemon.stop` left off: nothing starts it by itself until then (the
 * host's GetDaemonEndpoint says so instead). The health poll then finds it answering.
 */
export function StartDaemonButton({ size = "sm", label = "Start the daemon" }: { size?: "sm" | "xs"; label?: string }) {
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Button
        size={size}
        disabled={starting}
        onClick={() => {
          setStarting(true);
          setFailed(null);
          startStoppedDaemon()
            .then(() => useHealthStore.getState().refresh())
            .catch((err: unknown) => {
              setFailed(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
              setStarting(false);
            });
        }}
        data-testid="start-daemon"
      >
        {starting ? "Starting…" : label}
      </Button>
      {failed && (
        <span className="truncate text-caption text-cf-error-text" role="alert">
          {failed}
        </span>
      )}
    </span>
  );
}
