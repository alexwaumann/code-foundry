import { renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useContentDismiss } from "./dialogFrame"

/** A dialog's content in the document, as Radix's portal puts it: each one after those opened before it. */
function content(): HTMLDivElement {
  const el = document.createElement("div")
  el.dataset.slot = "dialog-content"
  el.appendChild(document.createElement("button"))
  document.body.appendChild(el)
  return el
}

/** A dialog open at `el`: its Escape goes to `request`. */
function open(el: HTMLElement, own: { onEscapeKeyDown?: (e: KeyboardEvent) => void } = {}) {
  const request = vi.fn()
  const { result } = renderHook(() => useContentDismiss(request, () => ({ frame: null as never, content: el }), document, null, own))
  return { request, handlers: result.current }
}

/** Its button, where the keyboard is. */
function button(el: Element): Element {
  const b = el.querySelector("button")
  if (!b) throw new Error("no button")
  return b
}

function escapeIn(el: Element): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
  Object.defineProperty(e, "target", { value: el })
  return e
}

afterEach(() => {
  document.body.replaceChildren()
})

describe("Escape while Radix still takes the dialog under for the top one", () => {
  it("goes to the dialog opened over it that has the keyboard, and the one under stays", () => {
    const sheetEscape = vi.fn((e: KeyboardEvent) => {
      e.preventDefault()
    })
    const sheet = open(content(), { onEscapeKeyDown: sheetEscape })
    const logsEl = content()
    const logs = open(logsEl)
    // Radix calls the sheet's handler: the layers have not rendered again since Logs opened.
    const e = escapeIn(button(logsEl))
    sheet.handlers.onEscapeKeyDown(e)
    expect(logs.request).toHaveBeenCalledWith("escape", expect.anything())
    expect(sheet.request).not.toHaveBeenCalled()
    expect(sheetEscape).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(true)
    // Logs's own handler, when Radix calls it too for the same Escape, closes nothing twice.
    logs.handlers.onEscapeKeyDown(e)
    expect(logs.request).toHaveBeenCalledTimes(1)
  })

  it("the keyboard left in a dialog under the top one: the top one takes the Escape, as Radix says", () => {
    const sheetEl = content()
    const sheet = open(sheetEl)
    const logs = open(content())
    logs.handlers.onEscapeKeyDown(escapeIn(button(sheetEl)))
    expect(logs.request).toHaveBeenCalledWith("escape", expect.anything())
    expect(sheet.request).not.toHaveBeenCalled()
  })

  it("the keyboard outside any dialog: the dialog Radix calls takes it", () => {
    const sheet = open(content())
    const outside = document.createElement("input")
    document.body.appendChild(outside)
    sheet.handlers.onEscapeKeyDown(escapeIn(outside))
    expect(sheet.request).toHaveBeenCalledWith("escape", expect.anything())
  })
})
