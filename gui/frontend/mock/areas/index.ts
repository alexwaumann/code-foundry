/**
 * The mock by area. Each file here holds one area's commands and RPCs; this module gathers
 * them for World (areaCommands) and for mock/server.ts (areaService), so an area grows in
 * its own file.
 */
import type { DescService } from "@bufbuild/protobuf";
import type { ServiceImpl } from "@connectrpc/connect";
import type { CommandEntry } from "../command";
import type { World } from "../world";
import type { AreaService } from "./area";
import * as threadLifecycle from "./threadLifecycle";
import * as threadConversation from "./threadConversation";
import * as projects from "./projects";
import * as github from "./github";
import * as shell from "./shell";
import * as services from "./services";
import * as themes from "./themes";
import * as plugins from "./plugins";
import * as data from "./data";
import * as ember from "./ember";
import * as files from "./files";
import * as artifacts from "./artifacts";
import * as layout from "./layout";
import * as requests from "./requests";
import * as undo from "./undo";

const areas = [threadLifecycle, threadConversation, projects, github, shell, services, themes, plugins, data, ember, files, artifacts, layout, requests, undo];

/** Every area's commands, in area order. */
export function areaCommands(world: World): CommandEntry[] {
  return areas.flatMap((a) => a.commands(world));
}

/**
 * A service's implementation: `own` (what mock/server.ts serves itself) with every area's
 * methods for it laid over, so an area's method replaces the server's.
 */
export function areaService<S extends DescService>(service: S, world: World, own: Partial<ServiceImpl<S>>): Partial<ServiceImpl<S>> {
  const key = service.name.charAt(0).toLowerCase() + service.name.slice(1);
  let impl = own;
  for (const a of areas) {
    const served = (a as unknown as Record<string, AreaService<S> | undefined>)[key];
    if (served) impl = { ...impl, ...served(world) };
  }
  return impl;
}
