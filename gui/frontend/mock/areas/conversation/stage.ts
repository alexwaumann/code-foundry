/**
 * composer.stage and composer.take (internal/command/commands_composer_stage.go): text, a quote of
 * a file's lines and files for a thread's composer, not sent. The world holds each staging
 * (world.composerHeld, internal/store/composer) until a window takes it; UiIntent.StageComposer
 * tells the windows when one shows the thread (the daemon's Viewed: a WatchThread stream on it).
 * The CLI gets the message; the app JSON only.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { verb, type CommandEntry } from "../../command";
import { askerOf, keepChat } from "../../emberChatKept";
import { CommandError } from "../../errors";
import { goQuote } from "../../invoke";
import type { World } from "../../world";
import { plainResult } from "./rpc";
import { trimSpace } from "../../goStrings";

/** composerStageMost: how long the text and the quote may each be, in characters, as the action has them. */
const STAGE_MOST = 16384;
/** quoteFileMost: how long a quote's file may be. */
const QUOTE_FILE_MOST = 1024;
/** stageAttachmentsMost: as many files as a message takes. */
const STAGE_ATTACHMENTS_MOST = 10;
/** composer.MostHeld: what one thread holds before a window takes it. */
const MOST_HELD = 32;
const QUOTE_LINES = /^([1-9][0-9]*)(?:-([1-9][0-9]*))?$/;

/** lineBreaks: all that a composer or a reader takes for the end of a line, as a line feed. */
const lineFeeds = (s: string) => s.replace(/\r\n|[\r\v\f\u0085\u2028\u2029]/g, "\n");

/** Go counts runes: code points, as Array.from does. */
const runes = (s: string) => Array.from(s).length;

/** stagedText: the quote's source, each quoted line after "> " (its trailing space trimmed), then the words. */
function stagedText(words: string, quote: string, file: string, lines: string): string {
  const parts: string[] = [];
  if (file) {
    parts.push(lines ? `${file}:${lines}` : file);
    // The line break that ends its last line starts no other.
    const body = lineFeeds(quote).replace(/\n$/, "");
    if (body) parts.push(body.split("\n").map((l) => `> ${l}`.replace(/\s+$/u, "")).join("\n"));
  }
  if (trimSpace(words)) parts.push(words);
  return parts.join("\n");
}

export function stageCommands(world: World): CommandEntry[] {
  return [
    verb("composer.stage", {
      run: (ctx, a) => {
        const words = a.text ?? "";
        const quote = a["quote-text"] ?? "";
        const file = a["quote-file"] ?? "";
        const lines = a["quote-lines"] ?? "";
        const files = a.attachments ? a.attachments.split("\n") : [];
        const invalid = (msg: string) => new CommandError("invalid", msg);
        if ((quote || lines) && !file) throw invalid("a quote names the file it is of");
        if (!trimSpace(words) && !file && files.length === 0) throw invalid("is empty: give text, a quote with --quote-file, or --attachments");
        if (runes(words) > STAGE_MOST) throw invalid(`is ${String(runes(words))} characters, more than ${String(STAGE_MOST)}`);
        if (runes(quote) > STAGE_MOST) throw invalid(`is ${String(runes(quote))} characters, more than ${String(STAGE_MOST)}`);
        if (file && (trimSpace(file) !== file || lineFeeds(file).includes("\n"))) throw invalid("is one line, without spaces around it");
        if (runes(file) > QUOTE_FILE_MOST) throw invalid(`is ${String(runes(file))} characters, more than ${String(QUOTE_FILE_MOST)}`);
        if (files.length > STAGE_ATTACHMENTS_MOST) throw invalid(`are ${String(files.length)} files, more than ${String(STAGE_ATTACHMENTS_MOST)}`);
        if (lines) {
          const m = QUOTE_LINES.exec(lines);
          if (!m) throw invalid(`${goQuote(lines)}: a line, as 12, or the first and the last, as 12-18`);
          if (m[2] && Number(m[2]) < Number(m[1])) throw invalid(`${goQuote(lines)}: the last line comes before the first`);
        }
        const id = a.thread ?? "";
        if (!id) throw invalid("needs a thread: pass its id as thread (--thread in the CLI, or run it inside a thread)");
        world.thread(id);
        keepChat(world, ctx, id);
        const by = askerOf(ctx);
        const attachments = files.map((f) => ({ path: world.stageAttachments(f, by)[0] ?? f, name: f.slice(f.lastIndexOf("/") + 1) }));
        const held = world.composerHeld.get(id) ?? [];
        if (held.length >= MOST_HELD) throw new ConnectError(`thread ${id} holds ${String(MOST_HELD)} things that no app window has shown yet: show the thread first`, Code.ResourceExhausted);
        world.composerHeld.set(id, [...held, { text: stagedText(words, quote, file, lines), attachments }]);
        // Every window learns that the thread holds something, and one that shows it takes it now.
        world.emit({ intent: { case: "stageComposer", value: { threadId: id } } });
        const shown = world.clients.windows() > 0 && world.logs.viewed(id);
        const message = ctx?.activeView ? "" : shown ? `in thread ${id}'s composer, which a window shows` : `held for thread ${id}'s composer until a window shows the thread`;
        return plainResult(message, { shown, threadId: id });
      },
    }),
    verb("composer.take", {
      run: (_ctx, a) => {
        const id = a.thread ?? "";
        const items = world.composerHeld.get(id) ?? [];
        world.composerHeld.delete(id);
        return plainResult(`${String(items.length)} taken`, { items });
      },
    }),
  ];
}
