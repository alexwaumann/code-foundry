#!/usr/bin/env bash
# Re-runs a red sweep (the ci workflow on a push to main, docs/notes/ci-rethink.md) whose
# only red jobs never got a runner. Run by the sweep-retry workflow when a sweep finishes
# red.
#
#   RUN_ID=99 RUN_ATTEMPT=1 scripts/sweep-retry.sh
#
# GitHub gives up on a hosted macOS job no runner picked up in about 15 minutes ("The job
# was not acquired by Runner of type hosted even after multiple attempts"): the job ends
# cancelled with no steps, and the sweep is red though nothing was tested. That is not a
# verdict on the tree, so the jobs are run again, up to MAX_ATTEMPTS attempts in all
# (docs/notes/sweep-retry.md).
#
# Nothing is re-run when:
#   - a red job ran at least one step: a real failure or a timeout, which a person reads;
#   - a newer sweep exists: it covers this commit, and a re-run would queue behind the
#     running sweep and take the pending newer one's place in the concurrency group;
#   - the run has used its attempts.
#
# Environment: RUN_ID, RUN_ATTEMPT (the finished run), GITHUB_REPOSITORY, GH_TOKEN
# (actions: write).
set -euo pipefail

WORKFLOW=ci.yml
MAX_ATTEMPTS="${MAX_ATTEMPTS:-3}"

repo="${GITHUB_REPOSITORY:?}"
run_id="${RUN_ID:?}"
attempt="${RUN_ATTEMPT:-1}"

# "<steps> <name>" for each job that is neither green nor skipped. The report job is not
# part of the sweep's result.
red="$(gh api "repos/$repo/actions/runs/$run_id/attempts/$attempt/jobs?per_page=100" \
  --jq '.jobs[] | select(.name != "report" and .conclusion != "success" and .conclusion != "skipped") | "\(.steps | length) \(.name)"')"

if [ -z "$red" ]; then
  echo "run $run_id attempt $attempt has no red job; nothing to re-run"
  exit 0
fi

names=()
while read -r steps name; do
  [ -n "$name" ] || continue
  if [ "$steps" != 0 ]; then
    echo "$name ran and failed: run $run_id is a real red sweep, not re-run"
    exit 0
  fi
  names+=("$name")
done <<<"$red"

if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
  echo "::warning::${names[*]} never got a runner in $attempt attempts of run $run_id; giving up. \`gh run rerun $run_id --failed\` tries again."
  exit 0
fi

newest="$(gh api "repos/$repo/actions/workflows/$WORKFLOW/runs?branch=main&event=push&per_page=1" --jq '.workflow_runs[0].id // empty')"
if [ "$newest" != "$run_id" ]; then
  echo "${names[*]} never got a runner, but sweep ${newest:-?} is newer than run $run_id and covers it; not re-run"
  exit 0
fi

gh run rerun "$run_id" --repo "$repo" --failed
echo "${names[*]} never got a runner: re-running them (attempt $((attempt + 1)) of $MAX_ATTEMPTS for run $run_id)"
