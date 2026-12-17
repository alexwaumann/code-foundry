import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { documentFetch } from "./documentFetch";
import { daemon } from "./endpoint";

const call = { url: "https://api.test/", method: "POST", headers: {}, body: "é", timeoutMs: 1000 };
const signal = new AbortController().signal;

it("asks the service the document belongs to and decodes the answer", async () => {
  const proxyFetch = vi.fn().mockResolvedValue({ status: 404, statusText: "Not Found", headers: { a: "b" }, body: new TextEncoder().encode("né"), url: call.url });
  const client = vi.spyOn(daemon, "client").mockResolvedValue({ proxyFetch } as never);
  const data = { status: 404, statusText: "Not Found", headers: { a: "b" }, body: "né", url: call.url };
  const page = { path: "/a.html", artifactId: "a", documentId: "d" };
  await expect(documentFetch(page, call, signal)).resolves.toEqual({ ok: true, data });
  expect(client).toHaveBeenLastCalledWith(PageService);
  const request = { ...call, body: new TextEncoder().encode("é") };
  expect(proxyFetch).toHaveBeenLastCalledWith({ ...page, ...request }, { signal, timeoutMs: expect.any(Number) as number });
  await documentFetch({ instance: "i", binding: "b" }, call, signal);
  expect(client).not.toHaveBeenLastCalledWith(PageService);
  expect(proxyFetch).toHaveBeenLastCalledWith({ instance: "i", binding: "b", ...request }, expect.anything());
});

it.each([[Code.DeadlineExceeded, "timeout"], [Code.InvalidArgument, "invalid"], [Code.Unavailable, "unavailable"]])("reports code %s as %s", async (code, want) => {
  vi.spyOn(daemon, "client").mockResolvedValue({ proxyFetch: () => Promise.reject(new ConnectError("why", code)) } as never);
  await expect(documentFetch({ instance: "i", binding: "b" }, call, signal)).resolves.toMatchObject({ ok: false, code: want, error: expect.stringContaining("why") as string });
});
