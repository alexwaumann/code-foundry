import { writeFileSync } from "node:fs";
import { pluginResourceTypes } from "../src/api/pluginResourceTypes";
writeFileSync("src/pagelib/resourceTypes.ts", pluginResourceTypes());
