import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MarkdownBody from "./MarkdownBody";

afterEach(cleanup);

it("retains source indexes and exact Markdown for nested tasks, starting at zero", () => {
  const text = "- [ ] Ship **now**\n  - [x] Test\n\n```\n- [ ] Example\n```";
  const task = vi.fn();
  const ui = render(<MarkdownBody text={text} onTask={task} />);
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(2);
  boxes.forEach((box) => { fireEvent.click(box); });
  expect(task.mock.calls).toEqual([
    [{ index: 0, checked: false, text: "Ship **now**" }, true],
    [{ index: 1, checked: true, text: "Test" }, false],
  ]);
  ui.rerender(<MarkdownBody text={text} taskOverrides={new Map([[0, true], [1, false]])} />);
  expect((boxes[0] as HTMLInputElement).checked).toBe(true);
  expect((boxes[1] as HTMLInputElement).checked).toBe(false);
  ui.rerender(<MarkdownBody text={text} />);
  expect((boxes[0] as HTMLInputElement).checked).toBe(false);
  expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).disabled).toBe(true);
});

it("has no implicit navigation, remote images or raw HTML controls", () => {
  const onLink = vi.fn();
  const ui = render(<MarkdownBody text={'[PR](https://github.com/a/b/pull/3) [relative](/path) ![Logo](https://example.org/img)\n\n<input type="checkbox">'} onLink={onLink} />);
  expect(ui.container.querySelector("img, a, input")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "PR" }));
  expect(onLink).toHaveBeenCalledExactlyOnceWith("https://github.com/a/b/pull/3");
});

it("resolves optional relative links and separates modified clicks without opening a frame", () => {
  const onLink = vi.fn();
  const onExternalLink = vi.fn();
  render(<MarkdownBody text="[PR](/a/b/pull/3) [jump](#one) [mail](mailto:a@b.example)"
    linkBase="https://github.com/" onLink={onLink} onExternalLink={onExternalLink} />);
  const button = screen.getByRole("button", { name: "PR" });
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(button.getAttribute("aria-description")).toBe("https://github.com/a/b/pull/3");
  fireEvent.click(button);
  fireEvent.click(button, { metaKey: true });
  expect(onLink).toHaveBeenCalledExactlyOnceWith("https://github.com/a/b/pull/3");
  expect(onExternalLink).toHaveBeenCalledExactlyOnceWith("https://github.com/a/b/pull/3");
});

it("projects only sanitized HTTPS images through an explicit renderer and keeps task indexes", () => {
  const image = vi.fn((src: string, alt: string) => <span>{alt} {src}</span>);
  const task = vi.fn();
  const ui = render(<MarkdownBody text={'![shot](https://a.test/shot)\n\n<img src="https://a.test/raw" alt="raw" onerror="bad()">\n\n<img src="http://a.test/plain">\n\n- [ ] Next'}
    image={image} onTask={task} />);
  expect(image.mock.calls).toEqual([["https://a.test/shot", "shot"], ["https://a.test/raw", "raw"]]);
  expect(ui.container.querySelector("img, [onerror]")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(task).toHaveBeenCalledExactlyOnceWith({ index: 0, checked: false, text: "Next" }, true);
});

it("sends a link where the author says: another address, an action, or nowhere", () => {
  const onLink = vi.fn();
  const open = vi.fn();
  const asked: string[] = [];
  const ui = render(<MarkdownBody text={"[setup](docs/setup.md#run) [usage](#usage) [gone](old.md) [site](https://a.test/) [other](../x)"} onLink={onLink}
    resolveLink={(href) => {
      asked.push(href);
      if (href === "docs/setup.md#run") return () => { open(href); };
      if (href === "#usage") return "/readme#usage";
      return href === "old.md" ? null : undefined;
    }} />);
  expect(asked).toEqual(["docs/setup.md#run", "#usage", "old.md", "https://a.test/", "../x"]);
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["setup", "usage", "site"]);
  for (const button of screen.getAllByRole("button")) fireEvent.click(button);
  expect(open).toHaveBeenCalledExactlyOnceWith("docs/setup.md#run");
  expect(onLink.mock.calls).toEqual([["/readme#usage"], ["https://a.test/"]]);
  expect(ui.container.querySelector("a")).toBeNull();
});

it("loads an image from where the author says, HTML ones too, and shows the alt text for none", () => {
  const ui = render(<MarkdownBody text={'![logo](img/logo.png) ![gone](gone.png) ![far](https://a.test/far.png)\n\n<img src="img/wide.png" alt="wide" width="200" onerror="bad()">'}
    resolveImage={(src) => (src.startsWith("img/") ? `blob:${src}` : src === "gone.png" ? null : undefined)} />);
  expect([...ui.container.querySelectorAll("img")].map((i) => [i.getAttribute("src"), i.alt, i.getAttribute("width")])).toEqual([
    ["blob:img/logo.png", "logo", null],
    ["blob:img/wide.png", "wide", "200"],
  ]);
  expect(ui.container.textContent).toContain("gone far");
  expect(ui.container.querySelector("[onerror]")).toBeNull();
});

it("gives a resolved image to the author's renderer", () => {
  const image = vi.fn((src: string, alt: string) => <span>{alt} {src}</span>);
  render(<MarkdownBody text="![a](a.png) ![b](https://b.test/b.png)" image={image} resolveImage={(src) => (src === "a.png" ? "data:image/png;base64,AA" : undefined)} />);
  expect(image.mock.calls).toEqual([["data:image/png;base64,AA", "a"], ["https://b.test/b.png", "b"]]);
});

it("never asks about, or opens, an address the sanitizer took out", () => {
  const link = vi.fn(() => "x");
  const image = vi.fn(() => "x");
  const text = '[a](javascript:alert(1)) [b](file:///etc/passwd) ![c](data:image/svg+xml,x)\n\n<a href="javascript:alert(1)">d</a><img src="javascript:alert(1)" alt="e"><script>bad()</script><iframe src="https://a.test"></iframe>';
  const ui = render(<MarkdownBody text={text} onLink={vi.fn()} resolveLink={link} resolveImage={image} />);
  expect(link).not.toHaveBeenCalled();
  expect(image).not.toHaveBeenCalled();
  expect(ui.container.querySelector("button, img, script, iframe, a")).toBeNull();
});
