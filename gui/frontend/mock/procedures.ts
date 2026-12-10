/**
 * Every procedure the generated code declares (the daemon's protoregistry.GlobalFiles), by
 * its path /<service>/<Method>: the tunnel's check of a stream's name (mock/tunnel.ts) and
 * the request decoding's input message (mock/requestBody.ts).
 */
import { readdirSync } from "node:fs";
import type { DescMethod, DescService } from "@bufbuild/protobuf";

export const procedures: Promise<Map<string, DescMethod>> = (async () => {
  const dir = new URL("../src/gen/codefoundry/v1/", import.meta.url);
  const out = new Map<string, DescMethod>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith("_pb.ts")) continue;
    const mod = (await import(new URL(f, dir).href)) as Record<string, unknown>;
    for (const v of Object.values(mod)) {
      const s = v as Partial<DescService> | undefined;
      if (s?.kind !== "service" || !s.methods) continue;
      for (const m of s.methods) out.set(`/${s.typeName ?? ""}/${m.name}`, m);
    }
  }
  return out;
})();
