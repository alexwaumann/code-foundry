import { useState, useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined, range: null };
  },
}));

const { GotoList, GotoRow } = await import("./GotoList");

/** Where the go-to list's highlight starts and goes when some rows cannot be picked (GotoList's pickable). */

interface Row {
  id: string;
  off: string;
}

// The rows a test changes after the list opened (the daemon's answer dimming some).
let later: Row[] | null = null;
const listeners = new Set<() => void>();
function setRows(rows: Row[]): void {
  later = rows;
  for (const l of listeners) l();
}
function useLater(): Row[] | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => later,
  );
}
const opened: string[] = [];

function List({ initial, withPickable = true }: { initial: Row[]; withPickable?: boolean }) {
  const rows = useLater() ?? initial;
  const [query, setQuery] = useState("");
  const shown = rows.filter((r) => r.id.includes(query));
  return (
    <GotoList<Row>
      page="test"
      items={shown}
      keyOf={(r) => r.id}
      renderItem={(r) => <GotoRow icon={null} label={r.id} dimmed={r.off || false} />}
      onOpen={(r) => {
        if (r.off === "") opened.push(r.id);
      }}
      query={query}
      onQueryChange={setQuery}
      placeholder="Search…"
      label="Test"
      empty="None."
      {...(withPickable && { pickable: (r: Row) => r.off === "" })}
    />
  );
}

const row = (id: string, off = ""): Row => ({ id, off });
const selected = () => screen.queryAllByTestId("goto-row").find((r) => r.dataset.selected !== undefined)?.dataset.key ?? null;
const input = () => screen.getByTestId("goto-input");

afterEach(() => {
  opened.length = 0;
  later = null;
  cleanup();
});

describe("the highlight of a pick with rows that cannot be picked", () => {
  it("starts on the first row that can be picked", () => {
    render(<List initial={[row("alpha", "Has an origin"), row("beta"), row("gamma")]} />);
    expect(selected()).toBe("beta");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(opened).toEqual(["beta"]);
  });

  it("starts on none when no row can be picked, and Enter picks nothing", () => {
    render(<List initial={[row("alpha", "Has an origin"), row("beta", "Not git")]} />);
    expect(selected()).toBeNull();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(opened).toEqual([]);
  });

  it("without pickable starts on the first row, dimmed or not (Go to Thread's Linked is still picked)", () => {
    render(<List initial={[row("alpha", "Linked"), row("beta")]} withPickable={false} />);
    expect(selected()).toBe("alpha");
  });

  it("moves on when an answer that comes later dims the highlighted row, while the user has not touched it", () => {
    render(<List initial={[row("alpha"), row("beta"), row("gamma")]} />);
    expect(selected()).toBe("alpha");
    act(() => {
      setRows([row("alpha", "Has an origin"), row("beta"), row("gamma")]);
    });
    expect(selected()).toBe("beta");
    act(() => {
      setRows([row("alpha", "Has an origin"), row("beta", "Has an origin"), row("gamma", "Not git")]);
    });
    expect(selected()).toBeNull();
  });

  it("stays where the user moved it when the answer dims that row", () => {
    render(<List initial={[row("alpha"), row("beta"), row("gamma")]} />);
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(selected()).toBe("beta");
    act(() => {
      setRows([row("alpha"), row("beta", "Has an origin"), row("gamma")]);
    });
    expect(selected()).toBe("beta");
  });

  it("stays where it is once the user has typed, when the answer dims that row", () => {
    render(<List initial={[row("alpha"), row("alps"), row("beta")]} />);
    fireEvent.change(input(), { target: { value: "al" } });
    expect(selected()).toBe("alpha");
    act(() => {
      setRows([row("alpha", "Has an origin"), row("alps"), row("beta")]);
    });
    expect(selected()).toBe("alpha");
  });

  it("a new query starts on the first row that can be picked among its rows", () => {
    render(<List initial={[row("alpha"), row("beta-one", "Has an origin"), row("beta-two")]} />);
    fireEvent.change(input(), { target: { value: "beta" } });
    expect(selected()).toBe("beta-two");
  });
});
