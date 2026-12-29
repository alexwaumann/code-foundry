/**
 * What the app shows about a file besides its contents: its icon, its size and line count, and the
 * language its source is highlighted in. Pure.
 */
import type { SupportedLanguages } from "@pierre/diffs";
import { FileArchive, FileCode, FileImage, FileJson, FileTerminal, FileText, File as FileIcon, type LucideIcon } from "lucide-react";
import { extOf } from "@/lib/filePath";

/** Files whose name the highlighter reads as plain text, though their source is a language it has. */
const SOURCE_LANGUAGES: Readonly<Record<string, SupportedLanguages>> = { svg: "xml", ndjson: "jsonl" };

/** The highlighter's language for a file's source where its name alone would not give it, else undefined. */
export function sourceLanguageOf(path: string): SupportedLanguages | undefined {
  return SOURCE_LANGUAGES[extOf(path)];
}

/** An HTML file, which a File tab shows Rendered as a page that acts for its thread (HtmlFile). */
export function isHtmlFile(path: string): boolean {
  const ext = extOf(path);
  return ext === "html" || ext === "htm";
}

const ARCHIVES = new Set(["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "dmg"]);
const SHELL = new Set(["sh", "bash", "zsh", "fish"]);
const PROSE = new Set(["md", "markdown", "mdx", "txt", "rst", "adoc"]);

/** A lucide file icon for the header: image, PDF, archive, JSON, shell, prose, else code (a plain file without an extension). */
export function fileIconOf(path: string, mime = ""): LucideIcon {
  const ext = extOf(path);
  if (mime.startsWith("image/")) return FileImage;
  if (mime === "application/pdf" || ext === "pdf") return FileText;
  if (ARCHIVES.has(ext)) return FileArchive;
  if (ext === "json" || ext === "jsonc") return FileJson;
  if (SHELL.has(ext)) return FileTerminal;
  if (PROSE.has(ext)) return FileText;
  return ext ? FileCode : FileIcon;
}

/** "312 B", "58 KB" (below 1 MiB), "4.2 MB"; KB and MB are 1024-based, as Finder's sizes are not but the daemon's caps are. */
export function formatSize(bytes: number): string {
  const KiB = 1024;
  const MiB = KiB * KiB;
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MB`;
  if (bytes >= KiB) return `${String(Math.round(bytes / KiB))} KB`;
  return `${String(bytes)} B`;
}

/** Lines in a text: a final newline ends the last line rather than starting another; "" has none. */
export function lineCount(text: string): number {
  if (!text) return 0;
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n - 1 : n;
}
