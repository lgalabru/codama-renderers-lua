-- Luacheck configuration for the generated Lua fixtures and e2e smoke tests.
--
-- The generated code targets Lua 5.3+ (native 64-bit integers, bitwise
-- operators, string.pack/string.unpack). `globals`/`read_globals` are left
-- empty on purpose: generated code must not define or read any global beyond
-- the Lua 5.3 standard library — every value is a local or lives in the
-- module table returned by `require`.
std = 'lua53'
max_line_length = 120

-- Intentionally-unused parameters in generated code are underscore-prefixed
-- (e.g. `deserialize_args(_data, pos)` for instructions without arguments,
-- where the uniform codec/builder signatures are kept on purpose).
ignore = { '21./_.*' }

-- Generated files embed IDL-provided content (doc comments, error messages,
-- account/argument names) whose line length the renderer does not control.
files['**/generated/**/*.lua'] = { max_line_length = false }
