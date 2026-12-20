import { expect, it } from "vitest";
import { LISTED, unknownAction, unknownVerb } from "@/lib/bridge";
import { commands } from "../../mock/gen/commands.json";
import { artifactActions } from "./artifactActions";

const REFERENCE = Object.values(import.meta.glob<string>(
  "../../../../internal/skills/files/code-foundry-plugin/reference/*.md", { query: "?raw", import: "default", eager: true },
)).join("\n");

// What a page's author is told after a wrong name has to exist itself.
it("sends the author of a wrong name to what is there", () => {
  const said = [unknownAction("x").error, unknownVerb("x").error, ...Object.values(LISTED)].join("\n");
  const named = [...said.matchAll(/code-foundry ([a-z]+(?:\.[a-z]+)*)(?![\w-])/g)].map(([, name]) => name);
  expect(named).toEqual(expect.arrayContaining(["daemon.capabilities", "data.list", "help"]));
  // The CLI's own help is no command of the daemon's.
  expect(named.filter((name) => name !== "help" && !commands.some((c) => c.name === name))).toEqual([]);
  expect(artifactActions.filter((name) => !REFERENCE.includes(`\`${name}\``) && !REFERENCE.includes(`"${name}"`))).toEqual([]);
});
