/**
 * What the mock threw where nobody awaited it: a timer's callback, a promise left alone. One
 * used to end the process, and with it the mock of a whole e2e worker: every test after it
 * failed for no reason of its own. The mock goes on instead, says so at once, and keeps the fault
 * under the name of the test that ran (POST /__mock/reset?test=…), for the next reset to fail
 * with and for the end of the run (GET /__mock/faults, e2e/teardown.ts).
 */

export interface MockFault {
  /** The test that ran when it was thrown, as its reset named it; "" outside e2e. */
  test: string;
  error: string;
}

let test = "";
let faults: MockFault[] = [];

/** The test that runs from now on (its reset). */
export function setMockTest(name: string): void {
  test = name;
}

/** Keeps what was thrown, and prints it with the test's name. */
export function recordFault(err: unknown): void {
  const error = err instanceof Error ? (err.stack ?? err.message) : String(err);
  faults.push({ test, error });
  console.error(`mock: thrown outside a call${test ? ` while "${test}" ran` : ""}, and kept running:\n${error}`);
}

/** The faults kept since the last take. */
export function takeFaults(): MockFault[] {
  const out = faults;
  faults = [];
  return out;
}

/** The process hooks: a fault is kept, not the end of the mock. */
export function catchFaults(): void {
  process.on("uncaughtException", recordFault);
  process.on("unhandledRejection", recordFault);
}
