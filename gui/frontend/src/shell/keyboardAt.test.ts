import { afterEach, beforeEach, expect, it } from "vitest";
import { keyboardAt, pageKeyEnded, pageKeyRuns, resetKeyboardAt } from "./keyboardAt";

let place: HTMLElement;
let field: HTMLInputElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="place" tabindex="-1"></div><input id="field">';
  place = document.getElementById("place") as HTMLElement;
  field = document.getElementById("field") as HTMLInputElement;
});

afterEach(() => {
  resetKeyboardAt();
  document.body.innerHTML = "";
});

it("is the shell's focus, and the page's place while a key of the page runs with nothing focused", () => {
  expect(keyboardAt()).toBe(document.body);
  pageKeyRuns(place);
  expect(keyboardAt()).toBe(place);
  pageKeyEnded(place);
  expect(keyboardAt()).toBe(document.body);
});

it("is the shell's focus once it moves, or a press lands in the shell", () => {
  pageKeyRuns(place);
  field.focus();
  expect(keyboardAt()).toBe(field);
  field.blur();
  expect(keyboardAt()).toBe(document.body);

  pageKeyRuns(place);
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(keyboardAt()).toBe(document.body);
});

it("is not a place that is gone, nor another page's that the keyboard went to", () => {
  pageKeyRuns(place);
  place.remove();
  expect(keyboardAt()).toBe(document.body);

  document.body.appendChild(place);
  pageKeyRuns(place);
  pageKeyEnded();
  expect(keyboardAt()).toBe(document.body);
});
