import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

/** A bundled plugin's folder (plugins/bundled/<name>): its manifest and the text files of its ui/, the libraries it ships among them. */
export function bundledPlugin(name: string): Record<string, string> {
  const root = fileURLToPath(new URL(`../../../plugins/bundled/${name}/`, import.meta.url));
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|m?js|html|css|svg)$/.test(file));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}
