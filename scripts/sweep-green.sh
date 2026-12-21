#!/usr/bin/env bash
# Prints the newest commit on a branch whose local sweep is green: the one a tip is built
# from and `make promote` releases (docs/notes/local-sweep.md). The local sweep posts a
# commit status (context local-sweep) on each commit it sweeps; this reads the branch's
# newest hundred commits and their statuses in one query. Prints nothing when none is
# green.
#
#   scripts/sweep-green.sh [owner/name] [branch] [context]
#
# Defaults: GITHUB_REPOSITORY (else the current repository), main, local-sweep.
set -euo pipefail

repo="${1:-${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}}"
branch="${2:-main}"
context="${3:-local-sweep}"

# shellcheck disable=SC2016 # $owner and friends are GraphQL variables
gh api graphql \
  -f owner="${repo%%/*}" -f name="${repo#*/}" -f ref="refs/heads/$branch" -f context="$context" \
  -f query='query($owner: String!, $name: String!, $ref: String!, $context: String!) {
    repository(owner: $owner, name: $name) { ref(qualifiedName: $ref) { target { ... on Commit {
      history(first: 100) { nodes { oid status { context(name: $context) { state } } } }
    } } } }
  }' \
  --jq '[.data.repository.ref.target.history.nodes[] | select(.status.context.state == "SUCCESS") | .oid] | first // empty'
