import { useRef, useState } from "react";
import { errorMessage } from "@/api/stream";

/** Callers are keyed by proposal id or follow-up revision. On success keep
 * that receipt locked until the board replaces it, even after the RPC ends. */
export function useFollowUpAction() {
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(command: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await command();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      sending.current = false;
    }
  }
  return { busy, error, run, clearError: () => { setError(""); } };
}
