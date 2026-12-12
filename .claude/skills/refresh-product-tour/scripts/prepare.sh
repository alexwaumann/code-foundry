#!/bin/bash
# Build exactly the fetched GUI in a disposable directory, independent of local edits.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git fetch origin main
rev=$(git rev-parse 'origin/main^{commit}')
run=$(mktemp -d /tmp/cf-tour.XXXXXX)
echo "Run directory: $run"
echo "$rev" > "$run/revision"
git archive "$rev" gui/frontend website docs/GETTING-STARTED.md internal plugins pluginsdk/ui | tar -xf - -C "$run"
cd "$run/gui/frontend"
# Give the fixture access to this process's own mock. No production code is patched.
printf '\nexport { world, server };\n' >> mock/server.ts
bun install --frozen-lockfile
NODE_ENV=development ./node_modules/.bin/vite build --mode development --outDir dist-e2e --logLevel warn
PLAYWRIGHT_SKIP_BROWSER_GC=1 ./node_modules/.bin/playwright install webkit
echo "Built $rev in $run"
