import { useSyncExternalStore, type ComponentType, type ReactNode } from "react";

type Module<P> = { default: ComponentType<P> };

/** A part of the page library that is loaded when it is first drawn, or earlier (early.ts). */
export interface Part<P> {
  /** Starts loading it, once. */
  load: () => Promise<unknown>;
  /** The part once it is here, and `fallback` until then. */
  Body: ComponentType<P & { fallback: ReactNode }>;
}

/**
 * A part drawn without a Suspense: what is drawn in a Suspense after its fallback React holds back
 * until 300 ms after the fallback was shown, most of the time a page takes to open, even when the
 * part comes a moment later. Here the part is drawn in the render after it comes, and at once
 * when it is here already. One that cannot be loaded throws where it is drawn, as `lazy` did.
 */
export function part<P extends object>(load: () => Promise<Module<P>>): Part<P> {
  let loading: Promise<Module<P>> | undefined;
  let state: { module: Module<P> } | { error: unknown } | undefined;
  const told = new Set<() => void>();
  const tell = () => { for (const one of told) one(); };
  const start = () => (loading ??= load().then(
    (module) => { state = { module }; tell(); return module; },
    (error: unknown) => { state = { error }; tell(); throw error; },
  ));
  const subscribe = (one: () => void) => {
    told.add(one);
    return () => { told.delete(one); };
  };
  function Body({ fallback, ...props }: P & { fallback: ReactNode }) {
    const now = useSyncExternalStore(subscribe, () => state);
    if (!now) {
      // Started as it is first drawn, as `lazy` does: no effect needs to run for it.
      start().catch(() => undefined);
      return fallback;
    }
    if ("error" in now) throw now.error;
    const Shown = now.module.default;
    return <Shown {...(props as P)} />;
  }
  return { load: start, Body };
}
