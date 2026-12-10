/** What a file of mock/areas exports (mock/areas/index.ts gathers them). */
import type { DescService } from "@bufbuild/protobuf";
import type { ServiceImpl } from "@connectrpc/connect";
import type { CommandEntry } from "../command";
import type { World } from "../world";

/** An area's commands, built for the world on every listing and invoke, like World.registry. */
export type AreaCommands = (world: World) => CommandEntry[];

/** An area's RPCs of one service: exported under the service's name in lower camel case (`threadService`). */
export type AreaService<S extends DescService> = (world: World) => Partial<ServiceImpl<S>>;
