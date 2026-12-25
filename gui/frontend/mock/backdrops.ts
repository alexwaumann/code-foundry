/**
 * The backdrops folder (backdrop.list, backdrop.import, backdrop.remove, backdrop.read)
 * without files: an import takes its type from the path's extension (the
 * daemon sniffs the content), names the copy from the path instead of the content, and
 * every image reads as the same small PNG. Selection goes through MockSettings like the
 * daemon's store goes through the settings store.
 */
import { createHash } from "node:crypto";
import type { Backdrop } from "../src/pagelib/operations";
import { Code, ConnectError } from "@connectrpc/connect";
import { HOME } from "./filesystem";
import { Hub } from "./hub";
import { goQuote } from "./invoke";
import { CommandError } from "./world";
import type { MockSettings } from "./settings";
import { MOCK_ATTACHMENT_PNG } from "./thread";

/** The store's folder (backdrop Options.Dir). */
const BACKDROPS_DIR = `${HOME}/.code-foundry/backdrops`;

const TYPES: Record<string, string> = { ".png": ".png", ".jpg": ".jpg", ".jpeg": ".jpg", ".webp": ".webp", ".gif": ".gif" };

interface MockBackdrop {
  name: string;
  size: number;
  width: number;
  height: number;
  added: Date;
}

/** The store's checkName: a file directly in the folder, not hidden. */
function checkName(name: string): void {
  if (name === "" || /[/\\]/.test(name) || name.startsWith(".")) throw new CommandError("invalid", `invalid argument: ${goQuote(name)} is not a file name in the backdrops folder`);
}

export class MockBackdrops {
  private images: MockBackdrop[] = [];
  /** An image came or went (backdrop.Changed). */
  readonly changes = new Hub<null>();

  constructor(private readonly settings: MockSettings) {
    settings.backdropExists = (name) => this.images.some((b) => b.name === name);
  }

  reset(): void {
    this.images = [];
  }

  /** As backdrop.list has them (backdropRecord). */
  list(): Backdrop[] {
    return this.images.map((b) => ({ name: b.name, size: b.size, ...(b.width && { width: b.width }), ...(b.height && { height: b.height }), addedAt: b.added.toISOString() }));
  }

  import(path: string) {
    if (!path.startsWith("/")) throw new CommandError("invalid", `invalid argument: image "${path}" is not absolute`);
    if (path.includes("missing")) throw new CommandError("notfound", `not found: image "${path}" does not exist`);
    if (path.includes("huge")) throw new CommandError("invalid", "invalid argument: the limit for a backdrop image is 24 MiB");
    const ext = TYPES[(/\.[a-z0-9]+$/i.exec(path)?.[0] ?? "").toLowerCase()];
    if (!ext) throw new CommandError("invalid", "invalid argument: not a PNG, JPEG, WebP or GIF image (its content is text/plain; charset=utf-8)");
    const name = createHash("sha256").update(path).digest("hex").slice(0, 32) + ext;
    let image = this.images.find((b) => b.name === name);
    if (!image) {
      image = { name, size: MOCK_ATTACHMENT_PNG.length, width: 48, height: 32, added: new Date() };
      this.images.push(image);
    }
    this.changes.publish(null);
    this.settings.update({ "appearance.backdrop": "custom", "appearance.backdrop_file": name });
    const out = this.list().find((b) => b.name === name);
    if (!out) throw new Error(`backdrop ${name} was not kept`);
    return out;
  }

  remove(name: string): void {
    checkName(name);
    // os.Remove of a path of PATH_MAX (1024) bytes or more: ENAMETOOLONG, an internal error.
    const path = `${BACKDROPS_DIR}/${name}`;
    if (Buffer.byteLength(path) >= 1024) throw new ConnectError(`backdrop: remove ${name}: remove ${path}: file name too long`, Code.Internal);
    if (!this.images.some((b) => b.name === name)) throw new CommandError("notfound", `not found: backdrop ${goQuote(name)}`);
    this.images = this.images.filter((b) => b.name !== name);
    this.changes.publish(null);
    if (this.settings.value("appearance.backdrop_file") !== name) return;
    const partial: Record<string, string> = { "appearance.backdrop_file": "" };
    if (this.settings.value("appearance.backdrop") === "custom") partial["appearance.backdrop"] = "forest";
    this.settings.update(partial);
  }

  read(name: string): { data: Uint8Array; mimeType: string } {
    checkName(name);
    if (!this.images.some((b) => b.name === name)) throw new CommandError("notfound", `not found: backdrop ${goQuote(name)}`);
    return { data: new Uint8Array(MOCK_ATTACHMENT_PNG), mimeType: "image/png" };
  }
}
