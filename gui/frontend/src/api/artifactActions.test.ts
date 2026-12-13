import { expect, it } from "vitest";
import catalog from "../../mock/gen/artifact-actions.json";
import { artifactActionGroup, artifactActions } from "./artifactActions";

it("only advertises the daemon's reviewed groups and commands", () => {
  expect(Object.fromEntries(artifactActions.map(name => [name, artifactActionGroup(name)])))
    .toEqual(Object.fromEntries(Object.entries(catalog).map(([name, item]) => [name, item.group])));
});
