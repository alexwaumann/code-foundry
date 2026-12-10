/**
 * Who may call the API, as internal/daemon/auth.go and host.go decide it: a request whose
 * Host is not a loopback name with the listener's port (or none) is 421; CORS reflects only
 * the Wails webview's origin (wails://localhost) and the dev origins (MOCK_DEV_ORIGINS, the
 * mock's CODE_FOUNDRY_DEV_ORIGINS: a port stands for http://127.0.0.1:<port> and
 * http://localhost:<port>; default 9245, Vite's), never `null` or any other origin, so a
 * page's request with the token is still blocked by its browser. The pages listener
 * (mock/pagesListener.ts) checks Host with allowedHost too, besides its grant hosts.
 */

/** canonicalOrigin: scheme://host:port of an http(s) origin on a loopback name; undefined otherwise. */
function canonicalOrigin(u: URL): string | undefined {
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  if (scheme !== "http" && scheme !== "https") return undefined;
  let host = u.hostname.toLowerCase();
  if (host === "[::1]" || host === "::1") host = "[::1]";
  else if (host !== "localhost" && host !== "127.0.0.1") return undefined;
  const port = u.port === "" ? (scheme === "https" ? 443 : 80) : Number(u.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  return `${scheme}://${host}:${String(port)}`;
}

/** ParseDevOrigins over MOCK_DEV_ORIGINS. */
export function parseDevOrigins(s: string): string[] {
  const out: string[] = [];
  for (const raw of s.split(",")) {
    const item = raw.trim();
    if (item === "") continue;
    if (/^\d+$/.test(item)) {
      out.push(`http://127.0.0.1:${item}`, `http://localhost:${item}`);
      continue;
    }
    try {
      const c = canonicalOrigin(new URL(item));
      if (c) out.push(c);
    } catch {
      // not an origin: left out
    }
  }
  return out;
}

const devOrigins = parseDevOrigins(process.env.MOCK_DEV_ORIGINS ?? "9245");

/**
 * allowedOrigin: the Wails webview, or a dev origin unless it is on the pages listener's
 * port (`pagesPort`; 0 checks none), whatever loopback name it uses: a page must not call
 * the API even when its listener's port is listed.
 */
export function allowedOrigin(origin: string | undefined, pagesPort: number): boolean {
  if (!origin) return false;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.username || u.password || (u.pathname !== "" && u.pathname !== "/" && u.protocol !== "wails:")) return false;
  if (u.protocol === "wails:") return u.hostname === "localhost";
  const c = canonicalOrigin(u);
  return c !== undefined && (pagesPort === 0 || !c.endsWith(`:${String(pagesPort)}`)) && devOrigins.includes(c);
}

/** allowedHost: a loopback name with the listener's port, or with none. */
export function allowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  let name = host;
  let p = "";
  const v6 = /^\[([^\]]*)\](?::(\d*))?$/.exec(host);
  if (v6) {
    name = v6[1] ?? "";
    p = v6[2] ?? "";
  } else if (host.includes(":")) {
    const i = host.lastIndexOf(":");
    name = host.slice(0, i);
    p = host.slice(i + 1);
    if (name.includes(":")) return false;
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(name.toLowerCase())) return false;
  return p === "" || p === String(port);
}

/** The headers a Connect browser client sends and reads (connectrpc.com/cors, as the daemon lists them). */
export const CORS_ALLOW_HEADERS = ["Authorization", "Content-Type", "Connect-Protocol-Version", "Connect-Timeout-Ms", "Connect-Accept-Encoding", "Connect-Content-Encoding", "Grpc-Timeout", "X-Grpc-Web", "X-User-Agent"].join(", ");
export const CORS_EXPOSE_HEADERS = ["Grpc-Status", "Grpc-Message", "Grpc-Status-Details-Bin", "Connect-Content-Encoding", "Content-Encoding", "Connect-Accept-Encoding", "Grpc-Accept-Encoding", "Grpc-Encoding"].join(", ");
