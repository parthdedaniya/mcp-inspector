#!/usr/bin/env bash
# MCP Inspector — build script.
# Inlines src/mcp-client.js and src/app.js into src/template.html and
# produces the single-file deliverable: index.html (zero external deps).
# Usage: ./build.sh
set -euo pipefail
cd "$(dirname "$0")"

python3 - <<'PYEOF'
import pathlib
tpl = pathlib.Path("src/template.html").read_text(encoding="utf-8")
client = pathlib.Path("src/mcp-client.js").read_text(encoding="utf-8")
app = pathlib.Path("src/app.js").read_text(encoding="utf-8")
assert "<!--MCP_CLIENT_JS-->" in tpl, "client placeholder missing"
assert "<!--APP_JS-->" in tpl, "app placeholder missing"
out = tpl.replace(
    "<!--MCP_CLIENT_JS-->",
    "<script>\n" + client + "\n</script>",
    1,
).replace(
    "<!--APP_JS-->",
    "<script>\n" + app + "\n</script>",
    1,
)
pathlib.Path("index.html").write_text(out, encoding="utf-8")
print(f"Built index.html ({len(out)} bytes)")
PYEOF

# Fail if any placeholder survived the build.
if grep -q "MCP_CLIENT_JS\|APP_JS" index.html; then
  echo "ERROR: placeholders left in index.html" >&2
  exit 1
fi
echo "Build OK: index.html"
