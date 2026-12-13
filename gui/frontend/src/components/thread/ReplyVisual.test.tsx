import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { plainText } from "./cite/citeDom";
import { revealVisualText } from "./cite/reveal";
import { ReplyVisual } from "./ReplyVisual";

afterEach(cleanup);

it("reconstructs only passive markup, bounded styles and SVG geometry", () => {
  const markup = `<style>body{display:none}</style><script>alert(1)</script><form><input></form><iframe srcdoc="x"></iframe>
  <div id="app" class="row" onclick="bad()" data-cite-item="fake" style="position:fixed;overflow:auto;background:url(x);color:var(--cf-text)">ok</div>
  <svg viewBox="0 0 10 10"><use href="#id"/><foreignObject><p>nested</p></foreignObject><rect width="6" fill="url(https://invalid)" stroke="var(--cf-accent)"/></svg>`;
  render(<ReplyVisual id="real" label="Chart" markup={markup} />);
  const root = screen.getByRole("group");
  expect(root.querySelector("style,script,form,input,iframe,use,foreignObject,[id],[class],[onclick],[data-cite-item]")).toBeNull();
  expect(root.textContent.trim()).toBe("ok");
  expect(screen.getByText("ok").style.cssText).toBe("color: var(--cf-text);");
  expect(root.querySelector("rect")?.getAttribute("width")).toBe("6");
  expect(root.innerHTML).not.toContain("url(");
});

it("restores nested disclosures and switches without changing citation offsets", () => {
  render(<ReplyVisual id="v" label="" markup={'<div data-tabs><div data-tab="First">first</div><div data-tab="Second"><details><summary>More</summary><p>second</p></details></div></div>'} />);
  const root = screen.getByRole("group");
  const pt = plainText(root);
  const second = screen.getByText("second");
  expect(second.closest("[hidden]")).toBeTruthy();
  revealVisualText(root, second.firstChild ?? second);
  expect(second.closest("[hidden]")).toBeNull();
  expect(second.closest("details")?.open).toBe(true);
  fireEvent.click(screen.getByText("First"));
  expect(second.closest("[hidden]")).toBeTruthy();
  expect(plainText(root).text).toBe(pt.text);
});
