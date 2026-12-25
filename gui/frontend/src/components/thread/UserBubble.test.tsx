import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DASHBOARD_KEY, dashboardResource } from "@/stores/gh";
import { ATTACHMENT_GONE } from "@/lib/compose";
import { seedPrWorld } from "@/test/prWorld";
import { UserBubble } from "./UserBubble";

// readAttachment serves a PDF (an empty type, so the store types it from the ".pdf" path)
// and an image; pdf.js does not run in jsdom, so lib/pdf is a fake with 2 pages.
const readAttachment = vi.hoisted(() =>
  vi.fn((path: string) => Promise.resolve(path.endsWith(".pdf") ? { data: new Uint8Array(1536), mimeType: "" } : { data: new Uint8Array([1]), mimeType: "image/png" })),
);
vi.mock("@/api/threads", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/api/threads")>()), readAttachment }));
const pdfSummary = vi.hoisted(() => vi.fn<(file: Blob) => Promise<{ pages: number; thumb: Promise<string> }>>(() => Promise.resolve({ pages: 2, thumb: Promise.resolve("data:image/png;base64,AA==") })));
const loadPdf = vi.hoisted(() =>
  vi.fn<(file: Blob) => Promise<unknown>>(() => Promise.resolve({ pages: 2, pageSize: () => Promise.resolve({ width: 300, height: 200 }), renderPage: () => Promise.reject(new Error("no canvas")), destroy: () => undefined })),
);
vi.mock("@/lib/pdf", () => ({ pdfSummary, loadPdf }));
// The dashboard a PR chip reads its state and title from: the mock's (src/test/prWorld.ts).
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  // PdfPages draws a page as it nears the view; nothing intersects in jsdom.
  globalThis.IntersectionObserver = class {
    observe(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  cleanup();
});

const chip = (i: string, name: string) => `![${name}](cf-attachment://${i})`;

describe("UserBubble", () => {
  it("a PDF the text refers to is a chip with its pages; one it does not is a PDF tile; the list says files", async () => {
    const atts = ["/att/0a.pdf", "/att/1b.pdf", "/att/2c.png"];
    render(<UserBubble text="(projected)" composerText={`Summarize ${chip("0", "spec.pdf")} and ${chip("2", "shot.png")}`} attachments={atts} createdAtMs={null} />);
    const pdf = await screen.findByRole("button", { name: "PDF spec.pdf, 2 pages" });
    expect(pdf.getAttribute("data-tag-kind")).toBe("pdf");
    expect(pdf.textContent).toBe("spec.pdf2 pages");
    expect(pdf.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(screen.getByRole("button", { name: "Image shot.png" }).getAttribute("data-tag-kind")).toBe("image");
    // Only the unreferenced PDF is a tile.
    const list = screen.getByRole("list", { name: "Attached files" });
    const tiles = list.querySelectorAll('[data-testid="thread-attachment"]');
    expect(tiles).toHaveLength(1);
    expect(tiles[0]?.getAttribute("data-kind")).toBe("pdf");
    expect(tiles[0]?.textContent).toBe("PDF");
    await screen.findByRole("button", { name: "Preview 1b.pdf, PDF, 2 pages, 2 KB" });
    // The blob is typed from the path, so pdf.js and the viewer read it as a PDF.
    expect(pdfSummary.mock.calls.map(([f]) => f.type)).toEqual(["application/pdf", "application/pdf"]);
  });

  it("a click on the chip opens the lightbox: name, size and pages, and the page stack", async () => {
    render(<UserBubble text="(projected)" composerText={`See ${chip("0", "spec.pdf")}`} attachments={["/att/0a.pdf"]} createdAtMs={null} />);
    expect(screen.queryByRole("list")).toBeNull();
    const pdf = await screen.findByRole("button", { name: "PDF spec.pdf, 2 pages" });
    act(() => {
      fireEvent.click(pdf);
    });
    const dialog = await screen.findByTestId("thread-attachment-preview");
    expect(dialog.getAttribute("data-kind")).toBe("pdf");
    expect(screen.getByTestId("thread-attachment-preview-name").textContent).toBe("spec.pdf");
    expect(screen.getByTestId("thread-attachment-preview-size").textContent).toBe("2 KB · 2 pages");
    await waitFor(() => {
      expect(dialog.querySelectorAll('[data-testid="pdf-page"]')).toHaveLength(2);
    });
    expect(loadPdf.mock.calls.at(-1)?.[0].type).toBe("application/pdf");
  });

  it("the page count in a staged name wins over pdf.js's, also when pdf.js cannot read the file", async () => {
    pdfSummary.mockImplementation((f: Blob) => (f.size === 1536 ? Promise.reject(new Error("unreadable")) : Promise.resolve({ pages: 2, thumb: Promise.resolve("data:image/png;base64,AA==") })));
    render(<UserBubble text="(projected)" composerText={`See ${chip("0", "long.pdf")}`} attachments={["/att/3c-7p.pdf", "/att/4d-~9p.pdf"]} createdAtMs={null} />);
    const pdf = await screen.findByRole("button", { name: "PDF long.pdf, 7 pages" });
    expect(pdf.getAttribute("data-pages")).toBe("7");
    // An estimate in the name is not shown as a count.
    const tile = screen.getByRole("list", { name: "Attached files" }).querySelector('[data-testid="thread-attachment"]');
    await screen.findByRole("button", { name: "Preview 4d-~9p.pdf, PDF, 2 KB" });
    expect(tile?.hasAttribute("data-pages")).toBe(false);
    pdfSummary.mockImplementation(() => Promise.resolve({ pages: 2, thumb: Promise.resolve("data:image/png;base64,AA==") }));
  });

  it("a PDF the daemon no longer has is a dashed chip that does not open", async () => {
    readAttachment.mockImplementationOnce(() => Promise.resolve(null as never));
    render(<UserBubble text="" composerText={`See ${chip("0", "old.pdf")}`} attachments={["/att/gone.pdf"]} createdAtMs={null} />);
    const pdf = await screen.findByRole("button", { name: "PDF old.pdf" });
    await waitFor(() => {
      expect(pdf.className).toContain("border-dashed");
    });
    expect((pdf as HTMLButtonElement).disabled).toBe(true);
    // The disabled chip takes no hover: its wrapper says why it does not open.
    const { hoverTooltipText } = await import("@/test/tooltip");
    expect(await hoverTooltipText(screen.getByTestId("thread-tag-tip"))).toBe(ATTACHMENT_GONE);
  });

  it("a chip that cuts its name shows it in full on hover; one that shows it whole has no tooltip", async () => {
    const long = "screenshot-2026-11-19-at-20.14.07-the-whole-window.png";
    render(<UserBubble text="" composerText={`See ${chip("0", long)} and ${chip("1", "a.png")}`} attachments={["/att/0a.png", "/att/1b.png"]} createdAtMs={null} />);
    const cut = await screen.findByRole("button", { name: `Image ${long}` });
    expect(cut.textContent).not.toBe(long);
    const { hoverTooltipText, tooltipText } = await import("@/test/tooltip");
    expect(await hoverTooltipText(cut)).toBe(long);
    expect(tooltipText(await screen.findByRole("button", { name: "Image a.png" }))).toBeNull();
  });

  it("a pull request tag is a chip in its state's colour; its tooltip is the title and owner/repo#N", async () => {
    seedPrWorld();
    dashboardResource.store.setState({ entries: {} });
    render(<UserBubble text="alexwaumann/code-foundry#138 broke it?" composerText="[#138](cf-pr://alexwaumann/code-foundry/138) broke it?" attachments={[]} createdAtMs={null} />);
    const chip = () => document.querySelector<HTMLElement>('[data-tag-kind="pr"]');
    expect(chip()?.textContent).toBe("#138");
    // #138 is merged on the dashboard, once it has been read.
    await waitFor(() => {
      expect(chip()?.dataset.state).toBe("merged");
    });
    expect(dashboardResource.store.getState().entries[DASHBOARD_KEY]?.data).toBeTruthy();
    fireEvent.pointerMove(chip() as HTMLElement, { pointerType: "mouse" });
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")?.textContent).toBe("chore(gh): pace requests through one worker\nalexwaumann/code-foundry#138");
    });
  });
});

describe("UserBubble: a thread tag (composer-threads.spec.ts)", () => {
  it("draws the thread's current name; its tooltip says the project, then what it is doing", async () => {
    const { seedWorld } = await import("@/test/projectsWorld");
    const { hoverTooltipText } = await import("@/test/tooltip");
    seedWorld();
    render(<UserBubble text='[Thread "Fix resize race" (id s-3)] has the same race' composerText="[An old name](cf-thread://s-3) has the same race" attachments={[]} createdAtMs={null} />);
    const chip = screen.getByTestId("thread-user").querySelector<HTMLElement>('[data-tag-kind="thread"]');
    if (!chip) throw new Error("no thread chip");
    expect(chip.textContent).toBe("Fix resize race");
    expect(chip.getAttribute("data-thread")).toBe("s-3");
    expect((await hoverTooltipText(chip)).replace(/\s+/g, " ")).toBe("code-foundry Idle");
  });
});
