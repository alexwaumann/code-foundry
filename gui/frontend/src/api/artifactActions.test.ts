import { expect, it } from "vitest";
import catalog from "../../mock/gen/artifact-actions.json";
import { artifactActions } from "./artifactActions";

it("offers a trusted page exactly the daemon's reviewed commands", () => {
  expect([...artifactActions].sort()).toEqual(Object.keys(catalog).sort());
});
