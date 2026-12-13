import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setThemePreference, setThemeSlots, startThemePublish } from "@/lib/theme";
import { DEFAULT_DARK, DEFAULT_LIGHT } from "@/themes";
import { HTML_PREVIEW_SANDBOX, THEME_ACK_MS } from "./HtmlFrame";
import { HtmlPreview } from "./HtmlPreview";

const previewFile = vi.fn();
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  previewFile: (...args: unknown[]) => previewFile(...args) as unknown,
}));

afterEach(() => {
  cleanup();
  previewFile.mockReset();
  setThemePreference("system");
  setThemeSlots({ light: DEFAULT_LIGHT, dark: DEFAULT_DARK });
});

describe("HtmlPreview", () => {
  it("loads the granted URL in a sandboxed frame and names the scope", async () => {
    previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/docs/a.html", scope: "/Users/me/proj", singleFile: false });
    render(<HtmlPreview path="/Users/me/proj/docs/a.html" text="<p>1</p>" name="a.html" />);
    const frame = await screen.findByTestId("file-html-frame");
    expect(previewFile).toHaveBeenCalledWith("", "/Users/me/proj/docs/a.html", undefined, expect.any(AbortSignal));
    // The frame's nonce in the query, the fragment left to the page (docs/notes/page-frame-states.md).
    expect(frame.getAttribute("src")).toMatch(/^http:\/\/127\.0\.0\.1:1\/preview\/g\/docs\/a\.html\?cf-nonce=[0-9a-f]{32}$/);
    // No owning thread (no thread's panel): an opaque origin, so it cannot reach another page's frame.
    expect(frame.getAttribute("sandbox")).toBe(HTML_PREVIEW_SANDBOX);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-same-origin");
    expect(frame.getAttribute("allow")).toBe("clipboard-write");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-top-navigation");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screen.getByTestId("file-html-footer").textContent).toBe("Sandboxed from Code Foundry · scripts and network on · loads files under ~/proj");
  });

  // The frame loads again at once under the grant it has (no waiting, no flash), and the grant is
  // read again, so the page comes back under what the daemon says of it now
  // (docs/notes/page-access-live.md); the same answer reloads nothing more.
  it("remounts the frame when the text changes, and reads the grant again", async () => {
    previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/a.html", singleFile: true });
    const { rerender } = render(<HtmlPreview path="/Users/me/a.html" text="one" name="a.html" />);
    const first = await screen.findByTestId("file-html-frame");
    expect(screen.getByTestId("file-html-footer").textContent).toContain("loads this file only");
    rerender(<HtmlPreview path="/Users/me/a.html" text="two" name="a.html" />);
    const second = screen.getByTestId("file-html-frame");
    expect(second).not.toBe(first);
    await waitFor(() => {
      expect(previewFile).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("file-html-frame")).toBe(second);
  });

  it("loads the page again on each Refresh press, though the text did not change, and reads the grant again", async () => {
    previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me", singleFile: false });
    const { rerender } = render(<HtmlPreview path="/Users/me/a.html" text="one" name="a.html" reloads={0} />);
    const first = await screen.findByTestId("file-html-frame");
    rerender(<HtmlPreview path="/Users/me/a.html" text="one" name="a.html" reloads={1} />);
    const second = screen.getByTestId("file-html-frame");
    expect(second).not.toBe(first);
    await waitFor(() => {
      expect(previewFile).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("file-html-frame")).toBe(second);
  });

  it("posts the theme to the frame on load and on every theme change", async () => {
    setThemePreference("dark");
    previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/x", singleFile: false });
    const { rerender } = render(<HtmlPreview path="/Users/me/x/a.html" text="x" name="a.html" />);
    const frame = await screen.findByTestId<HTMLIFrameElement>("file-html-frame");
    // The frame is in the DOM once its commit lands, but that commit's effects may not have
    // run yet (the grant resolved outside act). HtmlFrame's theme subscription posts once when
    // it starts; left pending, it would run inside fireEvent below and count as a fourth post.
    // React flushes a commit's effects before it starts another update, so rerendering settles
    // the mount before the spy goes on (docs/notes/flaky-ci-tests.md).
    rerender(<HtmlPreview path="/Users/me/x/a.html" text="x" name="a.html" />);
    expect(screen.getByTestId("file-html-frame")).toBe(frame);
    const win = frame.contentWindow;
    if (!win) throw new Error("no contentWindow");
    const post = vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
    // The frame also pings each load (HtmlFrame's check that the page is still there).
    const themes = () => post.mock.calls.filter(([m]) => (m as { type?: string }).type === "cf:theme");
    fireEvent.load(frame);
    expect(post.mock.calls.filter(([m]) => (m as { type?: string }).type === "cf:ping")).toEqual([[{ type: "cf:ping", seq: 1 }, "*"]]);
    const [msg, target] = themes().at(-1) ?? [];
    expect(target).toBe("*");
    expect(msg).toMatchObject({ type: "cf:theme", id: "github-dark", scheme: "dark" });
    expect((msg as { vars: Record<string, string> }).vars["--cf-text"]).toMatch(/^#/);
    act(() => {
      setThemeSlots({ dark: "nord" });
    });
    expect(themes().at(-1)).toEqual([expect.objectContaining({ type: "cf:theme", id: "nord", scheme: "dark" }), "*"]);
    act(() => {
      setThemePreference("light");
    });
    expect(themes().at(-1)).toEqual([expect.objectContaining({ type: "cf:theme", id: "github-light", scheme: "light" }), "*"]);
    expect(themes()).toHaveLength(3);
  });

  it("gives the frame the app's color-scheme, which WebKit hands the page as prefers-color-scheme", async () => {
    setThemePreference("light");
    const grant = Promise.resolve({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/x", singleFile: false });
    previewFile.mockReturnValue(grant);
    render(<HtmlPreview path="/Users/me/x/a.html" text="x" name="a.html" />);
    // Settle the frame's subscription inside act. Finding the DOM node alone
    // can return before React has subscribed to theme changes.
    await act(async () => { await grant; });
    const frame = screen.getByTestId<HTMLIFrameElement>("file-html-frame");
    expect(frame.style.colorScheme).toBe("light");
    act(() => {
      setThemePreference("dark");
    });
    expect(screen.getByTestId("file-html-frame")).toBe(frame);
    expect(frame.style.colorScheme).toBe("dark");
  });

  /** A load of the frame, its document answering the ping as frame.js does: whether it uses the app's theme. */
  const loadsUsingTheme = (frame: HTMLIFrameElement, theme: boolean) => {
    fireEvent.load(frame);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "cf:here", seq: 1, files: ["/preview/g/a.html"], theme }, source: frame.contentWindow, origin: "null" }));
    });
  };

  it("reloads a page that uses the app's theme on a new published theme, unless the page acked cf:theme", async () => {
    setThemePreference("dark");
    const stop = startThemePublish(() => Promise.resolve(), () => () => undefined, 0);
    try {
      previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/x", singleFile: false });
      render(<HtmlPreview path="/Users/me/x/a.html" text="x" name="a.html" />);
      const frame = await screen.findByTestId<HTMLIFrameElement>("file-html-frame");
      loadsUsingTheme(frame, true);
      expect(frame.dataset.load).toBe("0");
      // A page that does not answer: the frame reloads THEME_ACK_MS after the publish.
      act(() => {
        setThemeSlots({ dark: "nord" });
      });
      await waitFor(() => {
        expect(screen.getByTestId("file-html-frame").dataset.load).toBe("1");
      });
      // A page that acks the message it was posted keeps its load.
      const next = screen.getByTestId<HTMLIFrameElement>("file-html-frame");
      loadsUsingTheme(next, true);
      act(() => {
        setThemeSlots({ dark: "dracula" });
        window.dispatchEvent(new MessageEvent("message", { data: { type: "cf:theme:ack" }, source: next.contentWindow, origin: "null" }));
      });
      await new Promise((r) => setTimeout(r, THEME_ACK_MS + 100));
      expect(screen.getByTestId("file-html-frame").dataset.load).toBe("1");
      // An ack from another window does not count.
      act(() => {
        setThemeSlots({ dark: "nord" });
        window.dispatchEvent(new MessageEvent("message", { data: { type: "cf:theme:ack" }, source: window, origin: "null" }));
      });
      await waitFor(() => {
        expect(screen.getByTestId("file-html-frame").dataset.load).toBe("2");
      });
    } finally {
      stop();
    }
  });

  it.each([
    ["said it does not use the app's theme", true],
    ["never said what it uses (no frame script)", false],
  ])("leaves a plain page in a File tab alone on a theme change: its document %s", async (_name, answers) => {
    setThemePreference("dark");
    const stop = startThemePublish(() => Promise.resolve(), () => () => undefined, 0);
    try {
      previewFile.mockResolvedValue({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/x", singleFile: false });
      render(<HtmlPreview path="/Users/me/x/a.html" text="x" name="a.html" />);
      const frame = await screen.findByTestId<HTMLIFrameElement>("file-html-frame");
      if (answers) loadsUsingTheme(frame, false);
      else fireEvent.load(frame);
      act(() => {
        setThemeSlots({ dark: "nord" });
      });
      act(() => {
        setThemePreference("light");
      });
      await new Promise((r) => setTimeout(r, THEME_ACK_MS + 100));
      expect(screen.getByTestId("file-html-frame")).toBe(frame);
      expect(frame.dataset.load).toBe("0");
    } finally {
      stop();
    }
  });

  it("shows the error with a Retry that asks again", async () => {
    previewFile.mockRejectedValueOnce(new Error("daemon says no"));
    previewFile.mockResolvedValueOnce({ url: "http://127.0.0.1:1/preview/g/a.html", scope: "/Users/me/x", singleFile: false });
    render(<HtmlPreview path="/Users/me/a.html" text="x" name="a.html" />);
    const err = await screen.findByTestId("file-html-error");
    expect(err.textContent).toContain("daemon says no");
    screen.getByRole("button", { name: "Retry" }).click();
    await screen.findByTestId("file-html-frame");
    expect(previewFile).toHaveBeenCalledTimes(2);
  });
});
