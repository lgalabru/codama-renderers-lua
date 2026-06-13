-- Supplemental tests for the generated shared runtime (run against the
-- kitchen-sink client). The conformance runner covers the happy paths and
-- most error paths via the shared vector corpus; this file exercises the
-- remaining validation branches and the runtime helpers the corpus's type
-- descriptor language cannot reach (remainder/fixed strings, raw struct and
-- enum codecs, direct bigint edge cases, ...).
--
-- Run with:
--   LUA_PATH="e2e/kitchen-sink/generated/?.lua;e2e/kitchen-sink/generated/?/init.lua;;" \
--       lua e2e/runtime_test.lua

local client = require('init')
local borsh = client.shared.borsh
local pubkey = client.shared.pubkey
local pda = client.shared.pda
local bigint = client.shared.bigint

local function expect_error(fn, fragment, label)
    local ok, err = pcall(fn)
    assert(not ok, label .. ': expected an error')
    assert(tostring(err):find(fragment, 1, true) ~= nil,
        label .. ": error '" .. tostring(err) .. "' does not contain '" .. fragment .. "'")
end

-- ---------------------------------------------------------------------------
-- borsh: scalar and passthrough validation
-- ---------------------------------------------------------------------------
expect_error(function() return borsh.encode(borsh.u8, 'nope') end,
    'codama.borsh: invalid u8 value', 'scalar write type error')
expect_error(function() return borsh.encode(borsh.u8, 300) end,
    'codama.borsh: invalid u8 value', 'scalar write range error')
expect_error(function() return borsh.decode(borsh.bool, '') end,
    'codama.borsh: not enough bytes to read bool', 'bool read underrun')
expect_error(function() return borsh.encode(borsh.u128, '\1\2\3') end,
    'codama.borsh: u128 values must be 16-byte strings', 'u128 write length error')
expect_error(function() return borsh.decode(borsh.u128, '\1\2\3') end,
    'codama.borsh: not enough bytes to read u128', 'u128 read underrun')
expect_error(function() return borsh.decode(borsh.pubkey, '\1\2\3') end,
    'codama.borsh: not enough bytes to read pubkey', 'pubkey read underrun')
expect_error(function() return borsh.encode(borsh.pubkey, '\1\2\3') end,
    'codama.borsh: pubkey values must be', 'pubkey write length error')
expect_error(function() return borsh.decode(borsh.u8, nil) end,
    'codama.borsh: decode expects a byte string', 'decode type error')

-- Raw 32-byte strings are accepted anywhere a Pubkey is.
local raw32 = string.rep('\7', 32)
assert(borsh.encode(borsh.pubkey, raw32) == raw32, 'pubkey write from raw bytes')

-- ---------------------------------------------------------------------------
-- borsh: shortu16 validation
-- ---------------------------------------------------------------------------
expect_error(function() return borsh.encode(borsh.shortu16, -1) end,
    'codama.borsh: shortu16 value out of range', 'shortu16 negative')
expect_error(function() return borsh.encode(borsh.shortu16, 0x10000) end,
    'codama.borsh: shortu16 value out of range', 'shortu16 too large')
expect_error(function() return borsh.encode(borsh.shortu16, 1.5) end,
    'codama.borsh: shortu16 value out of range', 'shortu16 non-integer')
-- A canonical-length encoding of a value beyond 0xffff must be rejected.
expect_error(function() return borsh.decode(borsh.shortu16, '\255\255\7') end,
    'codama.borsh: shortu16 value out of range', 'shortu16 decoded value too large')

-- ---------------------------------------------------------------------------
-- borsh: strings and bytes (fixed / remainder variants)
-- ---------------------------------------------------------------------------
expect_error(function() return borsh.encode(borsh.string, 42) end,
    'codama.borsh: expected a string', 'prefixed string write type error')

local fixed4 = borsh.string_fixed(4)
assert(borsh.encode(fixed4, 'abcd') == 'abcd', 'fixed string write')
assert(borsh.decode(fixed4, 'abcd') == 'abcd', 'fixed string read')
expect_error(function() return borsh.encode(fixed4, 'abc') end,
    'codama.borsh: fixed string values must be 4-byte strings', 'fixed string length error')

assert(borsh.encode(borsh.string_remainder, 'tail') == 'tail', 'remainder string write')
local tail, tail_pos = borsh.decode(borsh.string_remainder, 'tail')
assert(tail == 'tail' and tail_pos == 5, 'remainder string read')
expect_error(function() return borsh.encode(borsh.string_remainder, 42) end,
    'codama.borsh: expected a string', 'remainder string type error')
assert(borsh.bytes_remainder == borsh.string_remainder, 'bytes_remainder aliases string_remainder')

-- ---------------------------------------------------------------------------
-- borsh: containers
-- ---------------------------------------------------------------------------
local arr3 = borsh.array(borsh.u8, 3)
expect_error(function() return borsh.encode(arr3, { 1, 2 }) end,
    'codama.borsh: expected a list of 3 items', 'fixed array size error')
expect_error(function() return borsh.encode(arr3, 'nope') end,
    'codama.borsh: expected a list of 3 items', 'fixed array type error')
expect_error(function() return borsh.encode(borsh.array_prefixed(borsh.u8, borsh.u32), 'nope') end,
    'codama.borsh: expected a list', 'prefixed array type error')

local rem = borsh.array_remainder(borsh.u16)
assert(borsh.encode(rem, { 1, 2 }) == '\1\0\2\0', 'remainder array write')
local rem_back, rem_pos = borsh.decode(rem, '\1\0\2\0')
assert(rem_back[1] == 1 and rem_back[2] == 2 and rem_pos == 5, 'remainder array read')
expect_error(function() return borsh.encode(rem, 'nope') end,
    'codama.borsh: expected a list', 'remainder array type error')

local map_codec = borsh.map(borsh.u8, borsh.u8)
expect_error(function() return borsh.encode(map_codec, 'nope') end,
    'codama.borsh: expected a table', 'map type error')
assert(borsh.encode(map_codec, { [1] = 10 }) == '\1\0\0\0\1\10', 'map single entry')
-- Unsortable keys (table.sort rejects booleans) still encode; the entry
-- order is just unspecified, so assert via a decode round trip.
local bool_map = borsh.map(borsh.bool, borsh.u8)
local bool_map_bytes = borsh.encode(bool_map, { [true] = 1, [false] = 2 })
assert(#bool_map_bytes == 8, 'bool-key map length')
local bool_map_back = borsh.decode(bool_map, bool_map_bytes)
assert(bool_map_back[true] == 1 and bool_map_back[false] == 2, 'bool-key map round trip')

expect_error(function() return borsh.encode(borsh.tuple({ borsh.u8 }), 'nope') end,
    'codama.borsh: expected a list', 'tuple type error')

-- ---------------------------------------------------------------------------
-- borsh: struct codec (with and without constructor)
-- ---------------------------------------------------------------------------
local point = borsh.struct({ { 'x', borsh.u8 }, { 'y', borsh.u8 } })
assert(borsh.encode(point, { x = 1, y = 2 }) == '\1\2', 'struct write')
expect_error(function() return borsh.encode(point, 'nope') end,
    'codama.borsh: expected a table', 'struct type error')
local made
local tagged = borsh.struct({ { 'x', borsh.u8 } }, function(v)
    made = true
    v.wrapped = true
    return v
end)
local tagged_value = borsh.decode(tagged, '\9')
assert(made and tagged_value.wrapped and tagged_value.x == 9, 'struct constructor')

-- ---------------------------------------------------------------------------
-- borsh: enum codec (default discriminant, error branches)
-- ---------------------------------------------------------------------------
local plain_enum = borsh.enum({ { name = 'A' }, { name = 'B', codec = borsh.struct({ { 'n', borsh.u8 } }) } })
assert(borsh.encode(plain_enum, { variant_name = 'A' }) == '\0', 'enum default u8 discriminant')
assert(borsh.encode(plain_enum, { variant_index = 1, n = 7 }) == '\1\7', 'enum write by index')
local b_back = borsh.decode(plain_enum, '\1\7')
assert(b_back.variant_name == 'B' and b_back.n == 7, 'enum read payload variant')
expect_error(function() return borsh.encode(plain_enum, 42) end,
    'codama.borsh: expected a tagged enum table', 'enum write type error')
expect_error(function() return borsh.encode(plain_enum, { variant_index = 9 }) end,
    'codama.borsh: unknown enum variant', 'enum write unknown index')
expect_error(function() return borsh.decode(plain_enum, '\9') end,
    'codama.borsh: unknown enum variant index: 9', 'enum read unknown index')

-- ---------------------------------------------------------------------------
-- pubkey helpers
-- ---------------------------------------------------------------------------
expect_error(function() return pubkey.new('short') end,
    'codama.pubkey: new expects a 32-byte string', 'pubkey.new length error')
assert(pubkey.is_pubkey(pubkey.new(raw32)), 'is_pubkey true')
assert(not pubkey.is_pubkey(raw32), 'is_pubkey false for raw strings')
assert(pubkey.to_base58(string.rep('\0', 32)) == '11111111111111111111111111111111',
    'to_base58 accepts raw byte strings')
assert(tostring(pubkey.new(string.rep('\0', 32))) == '11111111111111111111111111111111', 'Pubkey __tostring')

-- ---------------------------------------------------------------------------
-- pda argument validation
-- ---------------------------------------------------------------------------
expect_error(function() return pda.is_on_curve('short') end,
    'codama.pda: is_on_curve expects a 32-byte string', 'is_on_curve type error')
expect_error(function() return pda.create_program_address({ 42 }, pubkey.new(raw32)) end,
    'codama.pda: seeds must be byte strings or Pubkey values', 'seed type error')
expect_error(function() return pda.create_program_address({ 'seed' }, 'not-32-bytes') end,
    'codama.pda: program_id must be a Pubkey or a 32-byte string', 'program id type error')
-- Raw 32-byte program ids and Pubkey seeds are both accepted.
local addr_from_raw = pda.create_program_address({ pubkey.new(raw32) }, string.rep('\1', 32))
local addr_from_pk = pda.create_program_address({ raw32 }, pubkey.new(string.rep('\1', 32)))
assert(addr_from_raw == addr_from_pk, 'seed/program id representations are interchangeable')
-- x = 0 with the sign bit set is NOT a valid point encoding (RFC 8032).
assert(pda.is_on_curve('\1' .. string.rep('\0', 30) .. '\128') == false, 'x=0 with sign bit rejected')

-- ---------------------------------------------------------------------------
-- bigint edge cases not reachable through the pda vectors
-- ---------------------------------------------------------------------------
expect_error(function() return bigint.new(-1) end,
    'codama.bigint: new expects a non-negative integer', 'bigint.new negative')
expect_error(function() return bigint.new(1.5) end,
    'codama.bigint: new expects a non-negative integer', 'bigint.new non-integer')
expect_error(function() return bigint.from_bytes_le('short') end,
    'codama.bigint: from_bytes_le expects a 32-byte string', 'from_bytes_le length error')
expect_error(function() return bigint.sub(bigint.new(1), bigint.new(2)) end,
    'codama.bigint: sub underflow', 'sub underflow assert')
assert(bigint.is_zero(bigint.new(0)), 'is_zero true')
assert(not bigint.is_zero(bigint.new(5)), 'is_zero false')
assert(bigint.cmp(bigint.new(3), bigint.new(5)) == -1, 'cmp less')
assert(bigint.cmp(bigint.new(5), bigint.new(3)) == 1, 'cmp greater')
assert(bigint.eq(bigint.new(7), bigint.new(7)), 'eq')
-- pow with a zero exponent returns 1 (the top-bit scan finds no set bit).
assert(bigint.eq(bigint.pow_mod(bigint.new(12345), bigint.new(0)), bigint.new(1)), 'pow_mod zero exponent')

print('runtime test passed')
