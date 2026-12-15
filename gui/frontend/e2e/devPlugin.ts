import { expect } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { mockPost, mockUrl } from "./fixtures";

/** A plugin of pages on the mock's disk: its files written and, with its question answered, `plugin dev` run on it. */
export async function devPlugin(dir: string, files: Record<string, string>) {
  const write = (path: string, text: string) => mockPost(`fs/write?path=${encodeURIComponent(`${dir}/${path}`)}&text=${encodeURIComponent(text)}`);
  for (const [path, text] of Object.entries(files)) await write(path, text);
  const res = await fetch(`${mockUrl}/codefoundry.v1.PluginService/Dev`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOCK_TOKEN}` },
    body: JSON.stringify({ path: dir, consent: true }),
  });
  expect(res.ok, await res.text()).toBe(true);
  return write;
}
