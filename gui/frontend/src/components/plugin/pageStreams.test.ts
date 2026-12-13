import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStreams } from "./pageStreams";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("keeps existing feeds through quick switches but defers new work and releases warmups", () => {
  const feeds = new PageStreams();
  const stop = vi.fn();
  const start = vi.fn(() => stop);
  const release = vi.fn();
  feeds.subscribe(start, release);
  feeds.setHidden(true, 100);
  expect(release).toHaveBeenCalledOnce();
  const cancel = feeds.subscribe(start);
  expect(start).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(80);
  feeds.setHidden(false, 100);
  vi.advanceTimersByTime(80);
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  cancel();
  feeds.setHidden(true, 100);
  vi.advanceTimersByTime(100);
  expect(stop).toHaveBeenCalledTimes(2);
  feeds.setHidden(false, 100);
  expect(start).toHaveBeenCalledTimes(3);
  feeds.dispose();
  expect(stop).toHaveBeenCalledTimes(3);
});

it("never restarts a cancelled or disposed watch, even when paused", () => {
  const feeds = new PageStreams();
  const stop = vi.fn();
  const start = vi.fn(() => stop);
  const unsubscribe = feeds.subscribe(start);
  feeds.setHidden(true, 0);
  unsubscribe();
  feeds.setHidden(false, 0);
  expect(start).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  feeds.subscribe(start);
  feeds.setHidden(true, 50);
  feeds.subscribe(start);
  feeds.dispose();
  vi.advanceTimersByTime(100);
  feeds.setHidden(false, 50);
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
});

it("keeps active feeds beyond grace and immediately follows pause and readmission", () => {
  const feeds = new PageStreams();
  const stop = vi.fn();
  const start = vi.fn(() => stop);
  const hide = vi.fn();
  feeds.subscribe(start, hide);
  feeds.setHidden(true, 20);
  feeds.setHidden(true, 20, true);
  feeds.subscribe(start);
  vi.advanceTimersByTime(500);
  expect(hide).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  feeds.setHidden(true, 20, false);
  expect(stop).toHaveBeenCalledTimes(2);
  const drop = feeds.subscribe(start);
  drop();
  feeds.setHidden(true, 20, true);
  feeds.setHidden(false, 20);
  expect(start).toHaveBeenCalledTimes(4);
  feeds.dispose();
  expect(stop).toHaveBeenCalledTimes(4);
});
