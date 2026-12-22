/** What the hooks that read share. */
import { useSyncExternalStore } from "react";
import { client, sdk } from "./client";
import { Failure } from "./fileParts";
import type { ReadTypes } from "./operations";
import type { ReadOptions } from "./view";

/** The page was given another target, so what was asked for the one before is over. */
export class Cancelled extends Error {}

/** Reads, and throws a Failure for what could not be read. */
export async function ask<K extends "file.read" | "file.url" | "git.compare" | "git.file">(name: K, args: ReadTypes[K][0], signal: AbortSignal): Promise<ReadTypes[K][1]> {
  const result = await (client.read as (name: K, args: ReadTypes[K][0], options: ReadOptions) => ReturnType<typeof client.read<K>>)(name, args, { signal });
  if (!result.ok && result.code === "cancelled") throw new Cancelled();
  if (!result.ok) throw new Failure(result.error, result.code);
  return result.data;
}

/** What a hook reads belongs to the page's target, so that a page given another one starts anew. */
export const useInstance = () => useSyncExternalStore(sdk.observe, () => client.getSnapshot()?.instance);
