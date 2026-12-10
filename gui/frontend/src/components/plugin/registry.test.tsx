import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { NODE_KINDS, type ViewNode } from "@/api/plugin";
import { emptyContext } from "@/stores/context";
import { draftKeyOf, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { demoView } from "@/test/pluginFixtures";
import { ViewContext, type ViewCtx } from "./context";
import { NodeList } from "./NodeList";
import { renderers } from "./nodes/index";

const ctx: ViewCtx = { watchKey: "w", instance: "hello/demo/thread:s-1", viewTab: "overview", uiContext: emptyContext, inert: false };

function inView(children: ReactNode, c: Partial<ViewCtx> = {}) {
  return render(<ViewContext.Provider value={{ ...ctx, ...c }}>{children}</ViewContext.Provider>);
}

afterEach(() => {
  cleanup();
  usePluginSurfacesStore.setState({ watches: {}, drafts: {}, resetTokens: {}, collapsed: {}, pending: {} });
});

describe("node renderer registry", () => {
  it("has a renderer for every node kind", () => {
    expect(Object.keys(renderers).sort()).toEqual([...NODE_KINDS].sort());
  });

  it("collapses a section on the host, per instance and view tab", () => {
    inView(<NodeList nodes={demoView("overview").nodes} />);
    const section = document.querySelector('[data-testid="plugin-section"][data-key="more"]');
    const toggle = section?.querySelector('[data-testid="plugin-section-toggle"]');
    if (!toggle) throw new Error("no toggle");
    fireEvent.click(toggle);
    expect(usePluginSurfacesStore.getState().collapsed[draftKeyOf(ctx.instance, ctx.viewTab, "more")]).toBe(true);
    expect(section?.getAttribute("data-collapsed")).toBe("true");
  });

  it("keeps typed values as drafts per instance, tab and form", () => {
    inView(<NodeList nodes={demoView("form").nodes} />, { viewTab: "form" });
    const name = screen.getAllByTestId("plugin-input")[0];
    if (!name) throw new Error("no input");
    fireEvent.change(name, { target: { value: "Ada" } });
    expect(usePluginSurfacesStore.getState().drafts[`${ctx.instance}\u0000form\u0000settings`]).toEqual({ name: "Ada" });
  });

  it("says so for a node of a kind it does not know", () => {
    const nodes: ViewNode[] = [{ key: "x" }];
    inView(<NodeList nodes={nodes} />);
    expect(screen.getByTestId("plugin-unknown-node")).toBeTruthy();
  });

  it("disables buttons while the view is inert (the plugin is down)", () => {
    inView(<NodeList nodes={demoView("log").nodes} />, { inert: true, viewTab: "log" });
    for (const b of screen.getAllByTestId("plugin-button")) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
});
