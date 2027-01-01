import { describe, expect, it } from "vitest";
import filesCss from "../components/files/files.css?raw";
import codeActionsCss from "../components/thread/codeActions.css?raw";
import threadCss from "../components/thread/thread.css?raw";
import indexCss from "../index.css?raw";
import * as ui from "./ui";
import { appTheme, cfColours, documentStyles, pageSafelist, typeRoleNames } from "./theme";

/** Every component module in components/ui, by file (tests left out). */
// The app's Dialog and DialogContent are left out: a page's are its own, over the whole app (./dialog.tsx),
// around the same parts (components/ui/dialog-frame.tsx). So is the Radix layer that a page's DialogContent
// draws itself as (dialog-layer.tsx): not a part that a page puts together.
const components = import.meta.glob<Record<string, unknown>>(
  ["../components/ui/*.tsx", "!../components/ui/*.test.tsx", "!../components/ui/dialog.tsx", "!../components/ui/dialog-layer.tsx"],
  { eager: true },
);

describe("@cf/ui (/cf/v1/ui.js)", () => {
  it("re-exports every component file in components/ui, every export unchanged", () => {
    expect(Object.keys(components).length).toBeGreaterThan(20);
    for (const [file, mod] of Object.entries(components)) {
      for (const [name, value] of Object.entries(mod)) {
        // A new file in components/ui goes in src/pagelib/ui.ts, and its exports in the pages
        // skill's reference/components.md (internal/skills/pages_test.go).
        expect(ui, `${file} exports ${name}; add the file to src/pagelib/ui.ts`).toHaveProperty(name, value);
      }
    }
  });

  it("has cn, and sonner's toast (from components/ui/sonner)", () => {
    expect(typeof ui.cn).toBe("function");
    expect(ui.cn("text-caption", "text-cf-text")).toBe("text-caption text-cf-text");
    expect(typeof ui.toast).toBe("function");
  });

  it("has a Badge per status, in the theme's own tints, so a status page paints with no colours of its own", () => {
    for (const status of ["success", "warning", "error"] as const) {
      const classes = ui.badgeVariants({ variant: status }).split(" ");
      expect(classes).toContain(`bg-cf-${status}-surface`);
      expect(classes).toContain(`text-cf-${status}-text`);
    }
  });
});

describe("the page theme (src/pagelib/theme.ts)", () => {
  it("carries index.css's @theme and type roles, not its base or the sidebar's brand", () => {
    const css = appTheme(indexCss);
    expect(css).toMatch(/^@theme inline \{/);
    expect(css).toContain("--color-cf-surface-raised: var(--cf-surface-raised);");
    expect(css).toContain("--radius-pane: var(--radius);");
    for (const role of ["text-body", "text-caption", "text-heading", "text-link", "text-code"]) {
      expect(css).toContain(`@utility ${role} {`);
    }
    expect(css).toContain("@keyframes cf-indeterminate {");
    expect(css).not.toContain("text-brand");
    expect(css).not.toContain("@layer base");
    expect(css).not.toContain("@custom-variant");
  });

  it("draws .cf-markdown as the File tab draws a Markdown file", () => {
    const css = documentStyles(indexCss, threadCss, codeActionsCss, filesCss);
    expect(css).toContain(".cf-markdown blockquote {");
    expect(css).not.toContain("cf-file-md");
    expect(css).not.toContain("cf-thread");
    // The File tab's heading after the one for a comment, which it overrides.
    expect(css.indexOf("@apply text-title")).toBeGreaterThan(css.indexOf("font-size: 1.3em"));
    expect(css.indexOf("font-size: 1.3em")).toBeGreaterThan(0);
    for (const rule of [".cf-markdown .cf-code-head {", ".cf-markdown.cf-markdown .cf-code > pre {", ".cf-markdown.cf-markdown .cf-table th {", ".cf-markdown .hljs-title,\n.cf-markdown .hljs-section,", "--t-mono: \"JetBrainsMono", "--t-red: var(--cf-error-text)"]) expect(css).toContain(rule);
    expect(css).not.toContain("streaming");
    // Nothing is left to a value the page does not have.
    for (const [, name] of css.matchAll(/var\((--t-[a-z-]+)/g)) expect(css).toMatch(new RegExp(`${name ?? ""}: [^;]+;`));
  });

  it("safelists every cf colour and type role", () => {
    const list = pageSafelist(indexCss);
    expect(cfColours(indexCss).length).toBeGreaterThan(50);
    for (const c of cfColours(indexCss)) expect(list).toContain(c);
    for (const r of typeRoleNames(indexCss)) expect(list).toContain(r);
  });
});
