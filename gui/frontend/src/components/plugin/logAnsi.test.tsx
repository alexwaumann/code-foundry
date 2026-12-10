/** A log node with `ansi` (pluginsdk/ui Log.ANSI): SGR spans in the theme's palette, other escapes gone, Copy without escapes. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogData } from "@/api/plugin";
import { copyText } from "@/lib/clipboard";
import { appendToLog } from "@/stores/pluginSurfaces";
import { LogNode } from "./nodes/LogNode";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn(() => Promise.resolve()) }));

const E = "\x1b";

function log(data: LogData) {
  return render(<LogNode node={{ key: "l", log: data }} data={data} />);
}

const rows = () => Array.from(screen.getByTestId("plugin-log-box").children).filter((el) => !el.textContent.startsWith("earlier"));

afterEach(cleanup);

describe("a log with ansi", () => {
  it("copies the text without escapes", () => {
    log({ ansi: true, text: `${E}[32mok${E}[0m\n${E}[1mbold${E}[0m\n` });
    fireEvent.click(screen.getByRole("button", { name: "Copy log" }));
    expect(copyText).toHaveBeenLastCalledWith("ok\nbold");
  });

  it("follows appended text, an escape split between two appends included", () => {
    let data: LogData = { ansi: true, text: `${E}[3` };
    data = appendToLog(data, `1mred${E}[0m\n`, []);
    log(data);
    expect(rows()[0]?.querySelector<HTMLElement>("[data-sgr]")?.style.color).toBe("var(--terminal-ansi-1)");
    expect(rows()[0]?.textContent).toBe("red");
  });
});
