import type { LucideIcon } from "lucide-react";
import { AlarmClock, Archive, CircleDot, FolderMinus, FolderPlus, MoveRight, Palette, Pencil, Pin, SpellCheck, Trash2 } from "lucide-react";
import { describe, expect, it } from "vitest";
import { changeIcon } from "./undoLines";

// Every verb that records an undo on main today (the registry's commands with Command.Undo), and
// the icon its line gets from its action word. A verb added with an undo whose word is new falls
// to the dot: add its word to the map, and the verb here.
const VERBS: [string, LucideIcon][] = [
  ["dictation.learn", SpellCheck],
  ["dictation.vocabulary.remove", FolderMinus],
  ["ember.memory.remove", FolderMinus],
  ["git.branch.delete", Trash2],
  ["project.edit", Pencil],
  ["project.rename", Pencil],
  ["space.remove", FolderMinus],
  ["tab.rename", Pencil],
  ["theme.save", Palette],
  ["thread.archive", Archive],
  ["thread.edit", Pencil],
  ["thread.pin", Pin],
  ["thread.project.add", FolderPlus],
  ["thread.project.remove", FolderMinus],
  ["thread.rename", Pencil],
  ["thread.snooze", AlarmClock],
  ["thread.space.move", MoveRight],
  ["workspace.edit", Pencil],
  ["workspace.remove", FolderMinus],
  ["workspace.rename", Pencil],
];

describe("changeIcon", () => {
  it.each(VERBS)("%s", (verb, icon) => {
    expect(changeIcon(verb)).toBe(icon);
  });

  it("no verb with an undo falls to the dot", () => {
    expect(VERBS.filter(([v]) => changeIcon(v) === CircleDot)).toEqual([]);
  });

  it("a verb whose action word is not known gets the dot", () => {
    expect(changeIcon("something.new-verb")).toBe(CircleDot);
  });
});
