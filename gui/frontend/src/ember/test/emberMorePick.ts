import { fireEvent, screen } from "@testing-library/react";

/** Opens the ⋯ menu and picks one of its items (a Radix menu opens on pointerdown). */
export function pickFromMore(name: "Requests" | "Memory" | "Activity"): void {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("menuitem", { name }));
}
