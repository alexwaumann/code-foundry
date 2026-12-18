/**
 * The ids GitHub gives a check (gh decode.go mapContext), for the fixtures that name checks
 * without them: a GitHub Actions job's numbers come from its URL (…/actions/runs/{run}/job/{job}),
 * another check run's from its name, and a commit status's id is its name.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { CheckRunSchema } from "../src/gen/codefoundry/v1/gh_pb";

type CheckInit = MessageInitShape<typeof CheckRunSchema>;

const ACTIONS_JOB = /\/actions\/runs\/(\d+)\/job\/(\d+)/;

/** A number of the name's, the same each time (FNV-1a). */
function numberOf(name: string): number {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619) >>> 0;
  return h;
}

/** runs with the ids of each that has none. */
export function withCheckIds(runs: CheckInit[] | undefined): CheckInit[] {
  return (runs ?? []).map((r) => {
    if (r.id) return r;
    const [, run, job] = ACTIONS_JOB.exec(r.url ?? "") ?? [];
    if (run && job) return { ...r, id: `CR_mock${job}`, checkRunId: BigInt(job), workflowRunId: BigInt(run) };
    if (r.workflow || r.app) {
      const n = numberOf(`${r.workflow ?? ""}/${r.name ?? ""}`);
      return { ...r, id: `CR_mock${String(n)}`, checkRunId: BigInt(n) };
    }
    return { ...r, id: r.name ?? "" };
  });
}
