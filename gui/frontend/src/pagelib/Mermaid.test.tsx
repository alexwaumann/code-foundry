import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DIAGRAM_SLOTS, type DiagramTheme } from "@/components/mermaid/mermaidTheme";
import type { RenderedDiagram } from "@/components/mermaid/types";
import { clearDiagramCache } from "@/components/mermaid/useDiagram";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COMPONENT_ALIASES } from "@/themes/slots";
import MarkdownBody from "./MarkdownBody";
import { Mermaid, SOURCE_BUTTON } from "./Mermaid";

// jsdom cannot lay out SVG text, so Mermaid itself does not run here (e2e/bundled-file-viewer-mermaid.spec.ts draws for real).
const { renderDiagram } = vi.hoisted(() => ({ renderDiagram: vi.fn<(source: string, look: DiagramTheme) => Promise<RenderedDiagram>>() }));
vi.mock("@/components/mermaid/render", () => ({ renderDiagram }));

const FLOW = "flowchart TD\n  a --> b\n";
const drawn: RenderedDiagram = { ok: true, id: "cfmmd1x", svg: '<svg id="cfmmd1x" viewBox="0 0 300 120"><g class="node"><text>a</text></g></svg>', type: "flowchart-v2", width: 300, height: 120, nodes: 2 };
const PARSE = "Parse error on line 2:\n  a --> --> b\n-------^\nExpecting 'NODE', got 'LINK'";

/** The slots /cf/v1/theme.css or the app puts on the page's root. */
function theme(sunken: string) {
  const root = document.documentElement;
  for (const slot of DIAGRAM_SLOTS) root.style.setProperty(slot, "#445566");
  root.style.setProperty("--cf-surface-sunken", sunken);
  root.style.colorScheme = "dark";
}

/** Lets the dynamic import, the render's promise and the root's observer settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  // jsdom has no media queries; the scheme the root says is what counts here.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  theme("#111111");
});
afterEach(() => {
  cleanup();
  renderDiagram.mockReset();
  clearDiagramCache();
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
});

describe("Mermaid in a page", () => {
  it("draws in the slots on the page's root, says what it drew, and draws again in the next theme's", async () => {
    renderDiagram.mockResolvedValue(drawn);
    const onDetails = vi.fn();
    const { container } = render(<Mermaid text={FLOW} onDetails={onDetails} />);
    expect(screen.getByRole("status").textContent).toBe("Drawing…");
    expect(onDetails).toHaveBeenLastCalledWith({ name: "Flowchart", nodes: null });
    await settle();
    expect(container.querySelector(".cf-mermaid svg")).not.toBeNull();
    expect(renderDiagram.mock.calls[0]?.[1].variables.primaryColor).toBe("#111111");
    expect(renderDiagram.mock.calls[0]?.[1].variables.darkMode).toBe(true);
    expect(onDetails).toHaveBeenLastCalledWith({ name: "Flowchart", nodes: 2 });
    theme("#eeeeee");
    await settle();
    expect(renderDiagram).toHaveBeenCalledTimes(2);
    expect(renderDiagram.mock.calls[1]?.[1].variables.primaryColor).toBe("#eeeeee");
  });

  it("shows the parser's message, with Show source only for a page that asks for it", async () => {
    renderDiagram.mockResolvedValue({ ok: false, message: PARSE });
    const onSource = vi.fn();
    const { rerender } = render(<Mermaid text={FLOW} onSource={onSource} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("This diagram cannot be drawn");
    expect(screen.getByRole("alert").querySelector("pre")?.textContent).toBe(PARSE);
    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(onSource).toHaveBeenCalledOnce();
    rerender(<Mermaid text={FLOW} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says so when the page has no theme to draw with, and does not draw", async () => {
    document.documentElement.removeAttribute("style");
    render(<Mermaid text={FLOW} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("The theme cannot draw a diagram");
    expect(renderDiagram).not.toHaveBeenCalled();
  });

  it("has the app's outline button, in the app's colour names", () => {
    // shadcn's `bg-accent` is the app's `bg-cf-control-hover` (themes/slots.ts).
    const own = (c: string) => c.replace(/-([a-z-]+?)(?=$|\/)/, (whole, name: string) => {
      const slot = COMPONENT_ALIASES[`--${name}`];
      return slot ? `-${slot.slice(2)}` : whole;
    });
    const app = cn(buttonVariants({ variant: "outline", size: "sm" })).split(" ");
    expect(SOURCE_BUTTON.split(" ")).toEqual(app.filter((c) => !/disabled:|aria-invalid:/.test(c)).map(own));
  });
});

describe("a mermaid fence in a cf-markdown document", () => {
  const text = `Before.\n\n\`\`\`mermaid\n${FLOW}\`\`\`\n`;
  const show = () => render(<div className="cf-markdown"><MarkdownBody text={text} copy={() => Promise.resolve(true)} /></div>);

  it("is the code block until the diagram is drawn, then the diagram in a frame", async () => {
    let done: (r: RenderedDiagram) => void = () => undefined;
    renderDiagram.mockReturnValue(new Promise((resolve) => { done = resolve; }));
    const { container } = show();
    await settle();
    expect(container.querySelector(".cf-code pre")?.textContent).toBe(FLOW.trimEnd());
    done(drawn);
    await settle();
    expect(container.querySelector(".cf-mermaid-fence .cf-mermaid svg")).not.toBeNull();
    expect(container.querySelector(".cf-code")).toBeNull();
  });

  it("stays the code block when it cannot be drawn, with the reason's line and the whole message under it", async () => {
    renderDiagram.mockResolvedValue({ ok: false, message: PARSE });
    const { container } = show();
    await settle();
    expect(container.querySelector(".cf-code pre")?.textContent).toBe(FLOW.trimEnd());
    expect(container.querySelector("details summary")?.textContent).toBe("Diagram not drawn: Parse error on line 2: Expecting 'NODE', got 'LINK'");
    expect(container.querySelector("details pre")?.textContent).toBe(PARSE);
  });

  it("is plain text outside cf-markdown, as every code block there is", async () => {
    const { container } = render(<MarkdownBody text={text} />);
    await settle();
    expect(container.querySelector("pre code")?.textContent).toBe(FLOW);
    expect(renderDiagram).not.toHaveBeenCalled();
  });
});
