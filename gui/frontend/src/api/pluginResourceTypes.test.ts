import { expect, it } from "vitest";
import types from "../pagelib/resourceTypes.ts?raw";
import { pluginResourceTypes } from "./pluginResourceTypes";

it("publishes the exact JSON fields and enums of the granted resource responses", () => {
  expect(types).toBe(pluginResourceTypes());
});
