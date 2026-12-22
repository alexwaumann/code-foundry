/**
 * Writes the names of icons that plugins and pages may use from the installed lucide-react, in
 * kebab case to internal/skills/icons.go and as the exports of `@cf/icons` to
 * src/pagelib/icons.ts: run it after a lucide bump (`bun scripts/pluginIcons.ts` from
 * gui/frontend). src/components/plugin/icons.test.ts fails while they differ. lucide's dynamic import map has its real kebab names, aliases
 * included (`trash-2` is an alias of `trash`).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import dynamicIconImports from "lucide-react/dynamicIconImports";
import { exportName } from "../src/components/plugin/icons";

const names = Object.keys(dynamicIconImports).sort((a, b) => (a < b ? -1 : 1));

function wrapped(items: string[], indent: string): string {
  const lines: string[] = [];
  let line = indent;
  for (const item of items) {
    if (line.length + item.length + 2 > 96) {
      lines.push(line.trimEnd());
      line = indent;
    }
    line += item + ", ";
  }
  lines.push(line.trimEnd());
  return lines.join("\n");
}

const out = `package skills

// iconNames are the lucide icon names (kebab case) a plugin.json may name. Any other
// well-formed name draws a plain circle. All of lucide with its aliases, sorted; written by
// gui/frontend/scripts/pluginIcons.ts.
var iconNames = []string{
${wrapped(names.map((name) => `"${name}"`), "\t")}
}
`;
writeFileSync(join(import.meta.dirname, "../../../internal/skills/icons.go"), out);

const module = `/**
 * /cf/v1/icons.js (\`@cf/icons\`): the icons of lucide-react by their plain names, those that the
 * plugin skill lists in kebab case, and none of the library's other names for them. Written by
 * scripts/pluginIcons.ts (docs/notes/page-library.md).
 */
export type { LucideIcon as IconComponent } from "lucide-react";
/* oxlint-disable typescript/no-deprecated -- a page that uses an old name goes on working */
export {
${wrapped([...new Set(names.map(exportName))], "  ")}
} from "lucide-react";
`;
writeFileSync(join(import.meta.dirname, "../src/pagelib/icons.ts"), module);
console.log(names.length, "icons");
