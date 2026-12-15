import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEAD_BUTTON as APP_HEAD_BUTTON } from "@/components/thread/CodeActions";
import { buttonVariants } from "@/components/ui/button";
import { highlightLines } from "@/lib/highlight";
import { cn } from "@/lib/utils";
import MarkdownBody from "./MarkdownBody";
import { HEAD_BUTTON } from "./MarkdownFence";

afterEach(cleanup);

const text = "Read [the guide](https://a.test/guide).\n\n```ts\nconst a = 1;\nlet b;\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
const inDocument = (ui: React.ReactNode) => <div className="cf-markdown">{ui}</div>;
const tokens = (root: HTMLElement) => [...root.querySelectorAll("pre [class^=hljs]")].map((t) => [t.textContent, t.className]);

describe("Markdown in a cf-markdown element", () => {
  it("draws the app's code block: its language, Copy and the app's colours", async () => {
    const copy = vi.fn(() => Promise.resolve(true));
    const { container } = render(inDocument(<MarkdownBody text={text} copy={copy} />));
    expect(container.querySelector(".cf-code-head")?.textContent).toContain("ts");
    // There before its colours, with the same text.
    expect(container.querySelector("pre")?.textContent).toBe("const a = 1;\nlet b;");
    await waitFor(() => { expect(tokens(container)).not.toEqual([]); });
    expect(container.querySelector("pre")?.textContent).toBe("const a = 1;\nlet b;");
    expect(tokens(container)).toEqual(highlightLines("const a = 1;\nlet b;", "typescript").flat().filter((t) => t.cls).map((t) => [t.text, t.cls]));

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
      await act(() => Promise.resolve());
      expect(copy).toHaveBeenCalledExactlyOnceWith("const a = 1;\nlet b;");
      expect(screen.getByRole("button", { name: "Copied" })).toBeDefined();
      act(() => { vi.advanceTimersByTime(1500); });
      copy.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
      await act(() => Promise.resolve());
      expect(screen.getByRole("button", { name: "Failed" })).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the colours of the lines that stay while a changed block gets its own", async () => {
    const fence = (code: string) => inDocument(<MarkdownBody text={`\`\`\`ts\n${code}\n\`\`\``} copy={vi.fn()} />);
    const { container, rerender } = render(fence("const a = 1;\nlet b;"));
    await waitFor(() => { expect(tokens(container)).toHaveLength(3); });
    rerender(fence("const a = 1;\nvar c;"));
    expect(container.querySelector("pre")?.textContent).toBe("const a = 1;\nvar c;");
    expect(tokens(container)).toEqual([["const", "hljs-keyword"], ["1", "hljs-number"]]);
    await waitFor(() => { expect(tokens(container)).toHaveLength(3); });
  });

  it("puts the colours of a long block in without changing its text", async () => {
    const code = Array.from({ length: 250 }, (_, i) => `let a${String(i)};`).join("\n");
    const { container } = render(inDocument(<MarkdownBody text={`\`\`\`ts\n${code}\n\`\`\``} copy={vi.fn()} />));
    expect(container.querySelector("pre")?.textContent).toBe(code);
    await waitFor(() => { expect(tokens(container)).toHaveLength(250); });
    expect(container.querySelector("pre")?.textContent).toBe(code);
  });

  it("frames a table, and lets a link break across lines and answer Enter", () => {
    const onLink = vi.fn();
    const { container } = render(inDocument(<MarkdownBody text={text} copy={vi.fn()} onLink={onLink} />));
    expect(container.querySelector(".cf-table > table td")?.textContent).toBe("1");
    const link = screen.getByRole("link", { name: "the guide" });
    expect(link.hasAttribute("href")).toBe(false);
    fireEvent.keyDown(link, { key: "Enter" });
    expect(onLink).toHaveBeenCalledExactlyOnceWith("https://a.test/guide");
  });

  it("is bare elements anywhere else", () => {
    const { container } = render(<MarkdownBody text={text} copy={vi.fn()} onLink={vi.fn()} />);
    expect(container.innerHTML).toBe(
      '<p>Read <button type="button" class="text-link" aria-description="https://a.test/guide">the guide</button>.</p>\n' +
        '<pre><code class="language-ts">const a = 1;\nlet b;\n</code></pre>\n' +
        "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
    );
  });

  it("has the app's button in its header", () => {
    const app = cn(buttonVariants({ variant: "ghost", size: "xs" }), APP_HEAD_BUTTON).split(" ");
    const named = app.map((c) => c.replace("bg-accent", "bg-cf-control-hover").replace(/(border|ring)-ring/, "$1-cf-focus"));
    expect(HEAD_BUTTON.split(" ")).toEqual(named.filter((c) => !/disabled:|aria-invalid:/.test(c)));
  });
});
