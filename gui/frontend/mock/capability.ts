/**
 * The daemon's scoped credentials (internal/capability): a bearer token that is not the
 * daemon's and lets its holder do only what its Scope allows, until it is revoked or
 * expires. Agent search's run holds one (mock/agentSearch.ts issues it, GET /__mock/search
 * shows it while the run lasts); the API's bearer check (mock/server.ts) looks a token up
 * here, and CommandService.Invoke checks the scope before anything else.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { CommandService } from "../src/gen/codefoundry/v1/command_pb";
import { HealthService } from "../src/gen/codefoundry/v1/health_pb";

/** ErrDenied. */
export const DENIED = "not allowed for agent search's credential";

/** TokenPrefix. */
const TOKEN_PREFIX = "cfcap_";

/** Scope: Search is the agent search the token belongs to. */
export interface Scope {
  search: string;
}

/** procedures: what the CLI needs to run a verb (its reachability probe, the command list, Invoke). */
const PROCEDURES = new Set([`/${HealthService.typeName}/Ping`, `/${CommandService.typeName}/List`, `/${CommandService.typeName}/Invoke`]);

/** AllowProcedure: a scoped token may call the procedure at this request path. */
export function allowProcedure(path: string): boolean {
  return PROCEDURES.has(path);
}

/** readCommands. */
const READ_COMMANDS = new Set(["thread.search", "thread.read"]);

/** AllowCommand: undefined when allowed, else the refusal's words (ErrDenied wrapped). */
export function allowCommand(s: Scope, name: string, args: Record<string, string>): string | undefined {
  if (s.search !== "") {
    if (READ_COMMANDS.has(name)) return undefined;
    if (name === "search.report") return args.search === s.search ? undefined : `${DENIED}: search.report for another search than ${s.search}`;
  }
  return `${DENIED}: ${name} (agent search may only run thread.search, thread.read and search.report)`;
}

/** The scope of the request being served (capability.WithScope / FromContext); undefined for the daemon token. */
const current = new AsyncLocalStorage<Scope>();

export function withScope<T>(s: Scope, fn: () => T): T {
  return current.run(s, fn);
}

export function scopeOf(): Scope | undefined {
  return current.getStore();
}

/** Registry: the tokens issued and not yet revoked, by their SHA-256. */
export class Credentials {
  private readonly grants = new Map<string, { scope: Scope; expires: number }>();

  private static key(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  /** Issue: a token for scope that expires after ttlMs at the latest; revoke ends it sooner. */
  issue(scope: Scope, ttlMs: number): { token: string; revoke: () => void } {
    const token = TOKEN_PREFIX + randomBytes(32).toString("hex");
    const key = Credentials.key(token);
    this.grants.set(key, { scope, expires: Date.now() + ttlMs });
    return {
      token,
      revoke: () => {
        this.grants.delete(key);
      },
    };
  }

  /** Lookup: token's scope; undefined when never issued, revoked or expired. */
  lookup(token: string): Scope | undefined {
    if (token === "") return undefined;
    const key = Credentials.key(token);
    const g = this.grants.get(key);
    if (!g) return undefined;
    if (Date.now() >= g.expires) {
      this.grants.delete(key);
      return undefined;
    }
    return g.scope;
  }
}
