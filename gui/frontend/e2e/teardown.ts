import { MOCK_TOKEN, WORKERS } from "../playwright.config";
import { faultsText } from "./fixtures";

/**
 * What a mock threw after its worker's last reset (mock/faults.ts): no later reset fails with
 * it, so the run does. Before the web servers stop (they are torn down after this).
 */
export default async function teardown(): Promise<void> {
  const base = Number(process.env.E2E_MOCK_PORT ?? 7799);
  const all: { test: string; error: string }[] = [];
  for (let i = 0; i < WORKERS; i++) {
    const res = await fetch(`http://127.0.0.1:${String(base + i)}/__mock/faults`, { headers: { authorization: `Bearer ${MOCK_TOKEN}` } }).catch(() => null);
    if (!res?.ok) continue;
    const { faults = [] } = (await res.json()) as { faults?: { test: string; error: string }[] };
    all.push(...faults);
  }
  if (all.length > 0) throw new Error(faultsText(all));
}
