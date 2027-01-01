#!/bin/bash
# Compile the skills' TypeScript examples against the page SDK's public declarations, as a
# plugin's author imports them: a ```ts or ```tsx fence that begins with an import is a whole
# module, which an agent copies as it is. What the dialogs export has to stay among them, so that
# their types are checked where an author meets them.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
ln -s "$PWD/gui/frontend/node_modules" "$tmp/node_modules"
cp internal/pagelib/dist/sdk.d.ts "$tmp/"
# Each example goes to <file>/<line of its fence>.tsx, so that tsc names where it is.
awk -v out="$tmp" '
  /^[ \t]*```[a-z]*[ \t]*$/ {
    if (!open) {
      open = 1; lang = $0; sub(/^[ \t]*```/, "", lang); sub(/[ \t]*$/, "", lang); start = FNR; body = ""
      next
    }
    open = 0
    if ((lang == "ts" || lang == "tsx") && body ~ /^import /) {
      dir = out "/" FILENAME
      system("mkdir -p \"" dir "\"")
      printf "%s", body > (dir "/" start ".tsx")
      close(dir "/" start ".tsx")
    }
    next
  }
  open { body = body $0 "\n" }
' internal/skills/files/code-foundry-plugin/reference/*.md internal/skills/files/code-foundry-pages/reference/*.md
for name in Dialog ask openDialog defineDialog useBeforeClose DialogResult DialogError; do
  grep -rqE "^import .*[{ ,]$name[ ,}]" "$tmp/internal" || {
    echo "No example imports $name: begin a \`\`\`tsx fence in the skills' references (internal/skills/files/*/reference) with its import, so that its types are checked as an author imports them." >&2
    exit 1
  }
done
cat > "$tmp/tsconfig.json" <<'EOF'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": []
  },
  "include": ["sdk.d.ts", "internal"]
}
EOF
(cd "$tmp" && "$OLDPWD/gui/frontend/node_modules/.bin/tsc" -p .) || {
  echo "An example in the skills' references does not compile (its file and the line of its fence are named above): fix it against internal/pagelib/dist/sdk.d.ts." >&2
  exit 1
}
