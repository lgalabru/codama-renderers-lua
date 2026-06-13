#!/usr/bin/env bash
set -eux

cd "$(dirname "$0")/.."

LUA="${LUA:-lua}"
LUAC="${LUAC:-luac}"
if [ -x /opt/homebrew/bin/lua ]; then LUA="${LUA_OVERRIDE:-/opt/homebrew/bin/lua}"; fi
if [ -x /opt/homebrew/bin/luac ]; then LUAC="${LUAC_OVERRIDE:-/opt/homebrew/bin/luac}"; fi

function test_project() {
    node ./e2e/generate.cjs "$1"
    # Syntax-check every generated Lua file.
    find "e2e/$1/generated" -name '*.lua' -print0 | xargs -0 -n 1 "$LUAC" -p
}

test_project dummy
test_project system
test_project memo
test_project pump-fun
test_project kitchen-sink

# Lint every generated file, the smoke tests and the e2e harness (conformance
# runner, vendored JSON decoder, coverage checker) with luacheck (see
# .luacheckrc). Skipped gracefully when luacheck is not installed.
if command -v luacheck >/dev/null 2>&1; then
    luacheck -q e2e/*/generated e2e/*/smoke_test.lua e2e/*.lua
else
    echo "luacheck not found; skipping lint sweep" >&2
fi

# Generated-Lua coverage: when LuaCov is installed (e.g. `luarocks --local
# install luacov`), every Lua run below executes under `-lluacov` and the
# suite ends with a >= 90% line-coverage gate on the generated shared/
# runtime (see .luacov and e2e/check_coverage.lua). Skipped gracefully when
# LuaCov is unavailable.
LUACOV_ENABLED=""
LUAROCKS_LR_PATH=""
if command -v luarocks >/dev/null 2>&1; then
    LUAROCKS_LR_PATH="$(luarocks --local path --lr-path 2>/dev/null || true)"
    if [ -n "$LUAROCKS_LR_PATH" ] && LUA_PATH="$LUAROCKS_LR_PATH;;" "$LUA" -e "require('luacov')" >/dev/null 2>&1; then
        LUACOV_ENABLED="yes"
        rm -f luacov.stats.out luacov.report.out
    fi
fi

function run_lua() {
    # run_lua <lua_path_prefix> <script>
    local lua_path_prefix="$1"
    shift
    if [ -n "$LUACOV_ENABLED" ]; then
        LUA_PATH="$lua_path_prefix;$LUAROCKS_LR_PATH;;" "$LUA" -lluacov "$@"
    else
        LUA_PATH="$lua_path_prefix;;" "$LUA" "$@"
    fi
}

# Run the smoke tests against the generated clients.
run_lua "e2e/system/generated/?.lua;e2e/system/generated/?/init.lua" e2e/system/smoke_test.lua
run_lua "e2e/pump-fun/generated/?.lua;e2e/pump-fun/generated/?/init.lua" e2e/pump-fun/smoke_test.lua
run_lua "e2e/kitchen-sink/generated/?.lua;e2e/kitchen-sink/generated/?/init.lua" e2e/kitchen-sink/smoke_test.lua

# Supplemental branch tests for the generated shared runtime.
run_lua "e2e/kitchen-sink/generated/?.lua;e2e/kitchen-sink/generated/?/init.lua" e2e/runtime_test.lua

# Cross-renderer conformance vectors (shared corpus in ../conformance).
run_lua "e2e/?.lua" e2e/conformance_runner.lua

# Coverage report + threshold gate.
if [ -n "$LUACOV_ENABLED" ]; then
    LUA_PATH="$LUAROCKS_LR_PATH;;" "$LUA" -e "require('luacov.reporter').report()"
    "$LUA" e2e/check_coverage.lua
else
    echo "luacov not found; skipping the generated-Lua coverage gate" >&2
fi

echo "All e2e tests passed."
