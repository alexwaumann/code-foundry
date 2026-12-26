import { expect } from "@playwright/test";
import { invokeAs, mockPost } from "./fixtures";

/** A plugin of pages on the mock's disk: its files written and, with its question answered, `plugin install --enable` run on it. */
export async function devPlugin(dir: string, files: Record<string, string>) {
  // The text goes in the body: a module in the address can be longer than a server takes.
  const write = (path: string, text: string) => mockPost(`fs/write?path=${encodeURIComponent(`${dir}/${path}`)}`, text);
  for (const [path, text] of Object.entries(files)) await write(path, text);
  const res = await invokeAs("", "plugin.install", { ref: dir, enable: "true" }, true);
  expect(res.ok, res.message).toBe(true);
  return write;
}

// A bundled plugin's files, read as the mock reads them for a built-in.
export { bundledPlugin } from "../mock/bundled";
