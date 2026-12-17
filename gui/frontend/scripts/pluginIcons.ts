/**
 * Writes internal/skills/icons.go from the installed lucide-react: run it after a lucide bump
 * (`bun scripts/pluginIcons.ts` from gui/frontend). src/components/plugin/icons.test.ts
 * fails while the two differ. lucide's dynamic import map has its real kebab names, aliases
 * included (`trash-2` is an alias of `trash`).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import dynamicIconImports from "lucide-react/dynamicIconImports";

const names = Object.keys(dynamicIconImports).sort((a, b) => (a < b ? -1 : 1));

const lines: string[] = [];
let line = "\t";
for (const name of names) {
  const item = `"${name}", `;
  if (line.length + item.length > 96) {
    lines.push(line.trimEnd());
    line = "\t";
  }
  line += item;
}
lines.push(line.trimEnd());

const out = `package skills

// iconNames are the lucide icon names (kebab case) a plugin.json may name. Any other
// well-formed name draws a plain circle. All of lucide with its aliases, sorted; written by
// gui/frontend/scripts/pluginIcons.ts.
var iconNames = []string{
${lines.join("\n")}
}
`;
writeFileSync(join(import.meta.dirname, "../../../internal/skills/icons.go"), out);
console.log(names.length, "icons");
