# Codama ➤ Renderers ➤ Lua

This package generates self-contained Lua clients from your Codama IDLs. The generated code targets **Lua 5.3+** (it relies on 64-bit integers, bitwise operators and `string.pack`/`string.unpack`) and has **no third-party Lua dependencies**.

## Installation

```sh
pnpm install @codama/renderers-lua
```

## Usage

Add the following script to your Codama configuration file:

```json
{
    "scripts": {
        "lua": {
            "from": "@codama/renderers-lua",
            "args": ["clients/lua/generated"]
        }
    }
}
```

Or call the visitor directly:

```js
import { renderVisitor } from '@codama/renderers-lua';

visit(codamaNode, renderVisitor('clients/lua/generated', options));
```

### Options

| Option                        | Description                                                                                                                            | Default |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `deleteFolderBeforeRendering` | Delete the target directory first.                                                                                                      | `true`  |
| `formatCode`                  | Syntax-check every generated file with `luac -p` (skipped gracefully when `luac` is not installed).                                     | `true`  |
| `modulePrefix`                | Lua module prefix baked into every generated `require(...)` call (see below).                                                           | `''`    |
| `linkOverrides`               | Override the module paths used for account/type/instruction/pda/program links.                                                          | `{}`    |
| `renderParentInstructions`    | When using nested instructions, also render the parent instructions.                                                                    | `false` |

## Generated layout

```
generated/
├── init.lua                  -- re-exports everything
├── programs.lua              -- program IDs (Pubkey constants)
├── errors.lua                -- error code constants + code → message lookup
├── accounts/<name>.lua       -- account data classes + PDA helpers
├── instructions/<name>.lua   -- instruction args codecs + builders
├── types/<name>.lua          -- defined types (structs, enums, aliases)
└── shared/
    ├── borsh.lua             -- Borsh codecs
    ├── pubkey.lua            -- 32-byte Pubkey + base58
    ├── pda.lua               -- create/find_program_address + ed25519 on-curve check
    ├── sha256.lua            -- pure-Lua SHA-256
    └── bigint.lua            -- 256-bit field arithmetic mod 2^255 - 19
```

Each module returns a table. Generated files reference each other with relative requires such as `require('shared.borsh')`. By default the generated directory itself must be on `package.path`:

```sh
LUA_PATH="clients/lua/generated/?.lua;clients/lua/generated/?/init.lua;;" lua my_script.lua
```

```lua
local client = require('init') -- or require individual modules
```

If you would rather put the *parent* directory on `package.path` (so you can `require('myclient')`), pass `modulePrefix: 'myclient'`, name the generated directory `myclient/` and the requires become `require('myclient.shared.borsh')`, etc.

## Working with the generated code

```lua
local client = require('init')
local pubkey = client.shared.pubkey

-- Build an instruction.
local ix = client.instructions.transfer_sol.build(
    { source = pubkey.from_base58('...'), destination = pubkey.from_base58('...') },
    { amount = 1000000 }
)
-- ix = { program_id = Pubkey, accounts = { { pubkey, is_signer, is_writable }, ... }, data = <string> }

-- Accounts and struct types are plain tables with a metatable constructor.
local nonce = client.accounts.nonce.new({ authority = ..., lamports_per_signature = 5000, ... })
local bytes = nonce:serialize()
local decoded = client.accounts.nonce.deserialize(bytes)

-- Scalar enums are name → integer constants.
local state = client.types.nonce_state.INITIALIZED

-- Data enums are tagged tables built with per-variant constructors:
-- { variant_index = <0-based>, variant_name = <string>, ...payload }.
local cmd = client.types.command.Move({ x = 1, y = 2 })

-- PDA helpers are generated for accounts with a linked PDA.
local address, bump = client.accounts.counter.find_counter_address(authority)
```

### Integer caveats

- Lua integers are **signed 64-bit**. `u64` values ≥ 2^63 must be expressed as their wrapped (negative) two's-complement value — e.g. `0xffffffffffffffff` is `-1` in Lua. `string.pack('<I8', v)` still produces the correct bytes, and decoding returns the same wrapped representation.
- `u128`/`i128` values are represented as **raw 16-byte little-endian binary strings**; the codecs pass the bytes through unchanged.
- `option` values use `nil` for "none", so an optional field set to `nil` is encoded as absent.

### PDA derivation

`shared/pda.lua` implements `create_program_address(seeds, program_id)` (sha256 of `seeds .. program_id .. "ProgramDerivedAddress"`, failing when the result is on the ed25519 curve) and `find_program_address(seeds, program_id)` (tries bumps 255 → 0). The on-curve check performs RFC 8032 §5.1.3 point decompression using the pure-Lua 256-bit field arithmetic in `shared/bigint.lua` (24-bit limbs, mod p = 2^255 - 19).

## Contributing

### Prerequisites

- [Node.js](https://nodejs.org/) >= 20.18.0
- [pnpm](https://pnpm.io/) 10.x
- [Lua](https://www.lua.org/) 5.3+ and `luac` (for running e2e tests)

### Setup, build and test

```sh
pnpm install
pnpm build
pnpm test:unit         # vitest unit tests (with v8 coverage thresholds, see below)
pnpm test:e2e          # generates Lua clients, lints them, runs the smoke tests,
                       # the conformance vectors and the generated-Lua coverage gate
```

The e2e projects are `dummy`, `system`, `memo`, `pump-fun` and `kitchen-sink`. To manually test one:

```sh
pnpm build
node e2e/generate.cjs system
LUA_PATH="e2e/system/generated/?.lua;e2e/system/generated/?/init.lua;;" lua e2e/system/smoke_test.lua
```

### Conformance vectors

`e2e/conformance_runner.lua` runs the shared cross-renderer vector corpus in
[`../conformance`](../conformance/README.md) against the **generated** runtime:
`borsh`, `base58`, `sha256` and `pda` vectors run against the kitchen-sink
client's `shared/` modules, while `instruction` and `account` vectors dispatch
to the generated system, memo, pump-fun and dummy fixture clients. The runner
prints passed/failed/skipped counts per mode and exits non-zero on any failure;
it is part of `pnpm test:e2e` and can be run standalone (after generating the
fixture clients) with:

```sh
LUA_PATH="e2e/?.lua;;" lua e2e/conformance_runner.lua
```

It skips gracefully when the corpus directory is missing. The handful of
`optional` vectors this runtime knowingly cannot honor (e.g. `some(none)` is
not representable because `nil` is the none sentinel; scalar enums decode as
raw integers) are listed — with reasons — in `OPTIONAL_SKIPS` at the top of the
runner and reported as skipped. Lua has no JSON support in its standard
library, so a small decode-only JSON parser is vendored at `e2e/json.lua`.

### Coverage

- **TypeScript** — `pnpm test:unit` runs vitest with `@vitest/coverage-v8` and
  enforces thresholds over `src/` (lines/statements/functions ≥ 90%,
  branches ≥ 92%; see `vitest.config.mts`).
- **Generated Lua** — when [LuaCov](https://lunarmodules.github.io/luacov/) is
  installed (`luarocks --local install luacov`), `pnpm test:e2e` runs the smoke
  tests, the supplemental runtime tests (`e2e/runtime_test.lua`) and the
  conformance runner under `-lluacov`, then enforces **≥ 90% line coverage on
  every generated `shared/` runtime module** (the kitchen-sink copy; the
  shared modules are byte-identical across the generated trees) and prints the
  per-file report for the full generated trees. Configuration lives in
  `.luacov`; the gate is implemented by `e2e/check_coverage.lua` and is
  skipped gracefully when LuaCov is not installed.

### Coding conventions (generated Lua)

The generated code follows the same conventions as our hand-written Lua SDKs, with one deliberate divergence: those SDKs target **LuaJIT 2.1**, while this renderer targets **Lua 5.3+** because the generated code relies on native 64-bit integers, bitwise operators and `string.pack`/`string.unpack` (none of which plain LuaJIT provides). The transferable practices apply:

- **`luacheck` clean, no globals.** Every generated file and smoke test passes `luacheck` (`std = 'lua53'`, see [`.luacheckrc`](.luacheckrc)) with zero warnings; `pnpm test:e2e` runs the sweep (skipped gracefully when `luacheck` is not installed). All values are locals or live in the module table returned by `require`; all requires are localized at the top of each module. Intentionally-unused parameters are underscore-prefixed, and generated files are exempt from the line-length limit only (their content embeds IDL-provided names, docs and error messages).
- **Greppable, prefixed error strings.** Shared runtime modules prefix every error with `codama.<module>:` (e.g. `codama.borsh: not enough bytes to read u64`); generated program modules prefix with the snake-case program name (e.g. `system: missing account 'destination' for instruction transfer_sol`). Validation errors are raised with `error(msg, 2)` so the failure points at the calling site.
- **Defensive deserialization.** Every codec bounds-checks before reading and fails with a clear, prefixed error instead of relying on raw `string.unpack` failures; option flags and enum variant indexes are validated.
- **Pure, side-effect-free modules.** Requiring a generated module has no side effects, data-enum variant constructors copy their input table instead of tagging it in place, and the runtime keeps no mutable shared state.
