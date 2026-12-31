import { describe, expect, it } from "vitest";
import { consentParts } from "./consentText";

// The daemon's plugin.ConsentText in its forms (internal/store/plugin/plugin.go).
describe("consentParts", () => {
  it.each([
    [
      "a program from a registry",
      "Enable Acme Data 1.2.0? It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data).",
      { name: "Acme Data", version: "1.2.0", from: "the registry https://plugins.acme.dev/index.json", runs: "bin/acme-data", body: "", warnings: [] },
    ],
    [
      "pages only, with skills",
      "Enable Board 0.3.0? It comes from the folder ~/src/board. It adds pages that can read your files and use Code Foundry for you. It runs no program of its own. It also teaches your agents 2 skills.",
      { name: "Board", version: "0.3.0", from: "the folder ~/src/board", runs: "", body: "It adds pages that can read your files and use Code Foundry for you. It runs no program of its own. It also teaches your agents 2 skills.", warnings: [] },
    ],
    [
      "a program of several words, an origin not known, a skill and a takeover",
      "Enable w 1.0.0? It can read your files and runs programs as you (node dist/main.js). It also teaches your agents 1 skill.\nIt replaces the plugin w from the folder /src/w: it removes 2 threads.",
      { name: "w", version: "1.0.0", from: "", runs: "node dist/main.js", body: "It also teaches your agents 1 skill.", warnings: ["It replaces the plugin w from the folder /src/w: it removes 2 threads."] },
    ],
    [
      "a text it does not know",
      "Something new to agree to.",
      { name: "this plugin", version: "", from: "", runs: "", body: "Something new to agree to.", warnings: [] },
    ],
  ])("%s", (_name, text, want) => {
    expect(consentParts(text)).toEqual(want);
  });
});
