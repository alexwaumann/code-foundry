import type { Page, WebSocket } from "@playwright/test";

const PROCEDURE = /codefoundry\.v1\.(\w+\/\w+)$/;

/**
 * Calls back with each stream the page opens on the tunnel, as "Service/Method", once the
 * stream is known: at once for a socket that names it in its path, at its head for a waiting
 * socket (/stream/), which names it there. A waiting socket that is never used calls nothing.
 */
export function onStream(page: Page, seen: (procedure: string, ws: WebSocket) => void): void {
  page.on("websocket", (ws) => {
    const named = PROCEDURE.exec(ws.url())?.[1];
    if (named) {
      seen(named, ws);
      return;
    }
    let head = true;
    ws.on("framesent", ({ payload }) => {
      if (!head) return;
      head = false;
      if (typeof payload !== "string") return;
      const procedure = (JSON.parse(payload) as { procedure?: unknown }).procedure;
      const m = typeof procedure === "string" ? PROCEDURE.exec(procedure) : null;
      if (m?.[1]) seen(m[1], ws);
    });
  });
}

/** A stream that routeStream caught, before any of it reached the daemon. */
export interface RoutedStream {
  /** Closes the window's socket with code, as a daemon that went away. */
  close(code: number): Promise<void>;
  /** Lets it through to the daemon; with fromServer, each message back goes through it, which sends it on with send. */
  pass(fromServer?: (message: string | Buffer, send: () => void) => void): void;
}

/**
 * Routes each stream of procedure ("Service/Method"), whether its socket names it in its path
 * or in its head (a waiting socket, which the route lets through when its head names another).
 */
export async function routeStream(page: Page, procedure: string, caught: (stream: RoutedStream) => void): Promise<void> {
  const mine = (named: string) => PROCEDURE.exec(named)?.[1] === procedure;
  await page.routeWebSocket((url) => mine(url.pathname), (ws) => {
    caught({
      close: (code) => ws.close({ code }),
      pass: (fromServer) => {
        const server = ws.connectToServer();
        if (fromServer) server.onMessage((m) => { fromServer(m, () => { ws.send(m); }); });
      },
    });
  });
  await page.routeWebSocket(/\/stream\/$/, (ws) => {
    // Connected at once, as the daemon's waiting socket is; what the window sends is held to its head.
    const server = ws.connectToServer();
    let head = true;
    ws.onMessage((message) => {
      if (!head) {
        server.send(message);
        return;
      }
      head = false;
      const named = typeof message === "string" ? (JSON.parse(message) as { procedure?: unknown }).procedure : undefined;
      if (typeof named !== "string" || !mine(named)) {
        server.send(message);
        return;
      }
      caught({
        close: async (code) => {
          await server.close();
          await ws.close({ code });
        },
        pass: (fromServer) => {
          if (fromServer) server.onMessage((m) => { fromServer(m, () => { ws.send(m); }); });
          server.send(message);
        },
      });
    });
  });
}
