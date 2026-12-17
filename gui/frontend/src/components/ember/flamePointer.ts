/** Follow the pointer near the flame, even before it crosses the flame itself.
 * Only the live icon listens. Never take capture or cancel a row's click. */
export function watchFlamePointer(el: HTMLElement, react: (kind: "hello" | "pet" | "boop") => void) {
  let frame = 0;
  let forget = 0;
  let lastStroke = 0;
  let from = 0;
  let direction = 0;

  function reset() {
    cancelAnimationFrame(frame);
    clearTimeout(forget);
    delete el.dataset.curious;
    el.style.removeProperty("--look-x");
    el.style.removeProperty("--look-y");
    el.style.removeProperty("--lean");
    lastStroke = 0;
    direction = 0;
  }

  function move(event: PointerEvent) {
    // Even a quick swipe counts. Sample the direction on the flame itself,
    // leaving the more expensive proximity check to the next painted frame.
    if (event.target === el && el.clientWidth) {
      const x = event.offsetX / el.clientWidth;
      const now = performance.now();
      if (!lastStroke || now - lastStroke > 500) {
        direction = 0;
        from = x;
      } else if (Math.abs(x - from) >= .3) {
        const next = Math.sign(x - from);
        if (direction && direction !== next) react("pet");
        direction = next;
        from = x;
      }
      lastStroke = now;
    }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const box = el.getBoundingClientRect();
      const dx = event.clientX - box.left - box.width / 2;
      const dy = event.clientY - box.top - box.height / 2;
      const distance = Math.hypot(dx, dy);
      if (!box.width || distance > box.width / 2 + 84) {
        if (el.dataset.curious) reset();
        return;
      }
      const scale = Math.max(distance, box.width / 2);
      el.dataset.curious = "true";
      el.style.setProperty("--look-x", (dx * 3 / scale).toFixed(2) + "px");
      el.style.setProperty("--look-y", (dy * 2 / scale).toFixed(2) + "px");
      el.style.setProperty("--lean", (dx * 11 / scale).toFixed(1) + "deg");
      clearTimeout(forget);
      forget = window.setTimeout(reset, 1150);
    });
  }

  const hello = () => { react("hello"); };
  const boop = (e: PointerEvent) => { if (e.button === 0) react("boop"); };
  el.addEventListener("pointerenter", hello);
  el.addEventListener("pointerdown", boop);
  document.addEventListener("pointermove", move, { passive: true });
  document.addEventListener("pointerleave", reset);
  window.addEventListener("blur", reset);
  return () => {
    reset();
    el.removeEventListener("pointerenter", hello);
    el.removeEventListener("pointerdown", boop);
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerleave", reset);
    window.removeEventListener("blur", reset);
  };
}
