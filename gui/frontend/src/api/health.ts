import { HealthService, type PingResponse } from "@/gen/codefoundry/v1/health_pb";
import { daemon, type DaemonConnection } from "./endpoint";
import { read } from "./reads";

/** View model for HealthService.Ping. Generated types stay inside src/api. */
export interface HealthView {
  pid: number;
  version: string;
  uptimeSeconds: number;
}

export function toHealthView(res: PingResponse): HealthView {
  const uptime = res.uptime;
  return {
    pid: res.pid,
    version: res.version,
    uptimeSeconds: uptime ? Number(uptime.seconds) + uptime.nanos / 1e9 : 0,
  };
}

/** Past this a daemon that accepts connections and never answers reads as down: a stopped process still accepts them. */
export const PING_TIMEOUT_MS = 5_000;

export async function ping(conn: DaemonConnection = daemon): Promise<HealthView> {
  try {
    const client = await conn.client(HealthService);
    return toHealthView(await client.ping({}, { timeoutMs: PING_TIMEOUT_MS }));
  } catch (err) {
    conn.invalidate();
    throw err;
  }
}

/** Where the daemon places the first-run welcome page (app.status's welcomePage). */
export async function welcomePage(conn?: DaemonConnection): Promise<string> {
  return (await read("app.status", {}, { conn })).welcomePage;
}
