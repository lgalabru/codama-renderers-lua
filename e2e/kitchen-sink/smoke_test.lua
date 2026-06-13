-- Smoke test for the kitchen-sink client (data enums, options, PDA account
-- helpers, optional args with defaults, 'either' signers).
-- Run with:
--   LUA_PATH="e2e/kitchen-sink/generated/?.lua;e2e/kitchen-sink/generated/?/init.lua;;" \
--       lua e2e/kitchen-sink/smoke_test.lua

local client = require('init')
local pubkey = client.shared.pubkey
local borsh = client.shared.borsh
local programs = client.programs
local counter = client.accounts.counter
local command = client.types.command
local do_thing = client.instructions.do_thing
local errors = require('errors')

local authority = pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

-- ---------------------------------------------------------------------------
-- Data enum round trips
-- ---------------------------------------------------------------------------
assert(command.serialize(command.PING) == '\0', 'empty variant encodes as the index byte')
assert(command.serialize(command.Ping()) == '\0', 'empty variant constructor')

local move = command.Move({ x = -1, y = 2 })
local move_bytes = command.serialize(move)
assert(move_bytes == '\1' .. string.pack('<i4', -1) .. string.pack('<i4', 2), 'struct variant bytes')
local move_back = command.deserialize(move_bytes)
assert(move_back.variant_index == 1 and move_back.variant_name == 'Move', 'struct variant tag round trip')
assert(move_back.x == -1 and move_back.y == 2, 'struct variant fields round trip')

local write = command.Write({ 'hello' })
local write_bytes = command.serialize(write)
assert(write_bytes == '\2\5\0\0\0hello', 'tuple variant bytes')
local write_back = command.deserialize(write_bytes)
assert(write_back.variant_name == 'Write' and write_back[1] == 'hello', 'tuple variant round trip')

-- Encoding by variant_name only (without index) also works.
assert(command.serialize({ variant_name = 'Ping' }) == '\0', 'encode by variant name')

-- Variant constructors are pure: the input table is copied, not mutated.
local move_input = { x = 5, y = 6 }
local tagged = command.Move(move_input)
assert(move_input.variant_index == nil and move_input.variant_name == nil,
    'variant constructor does not mutate its input')
assert(tagged.x == 5 and tagged.variant_name == 'Move', 'variant constructor copies fields')

-- Unknown variants fail with a greppable, prefixed error.
local ok_enum, err_enum = pcall(command.serialize, { variant_name = 'Nope' })
assert(not ok_enum and err_enum:find('codama.borsh: unknown enum variant', 1, true), 'unknown variant error')

-- ---------------------------------------------------------------------------
-- Account with option field + omitted discriminator
-- ---------------------------------------------------------------------------
local acc = counter.new({ authority = authority, count = 7, label = 'lamp', tag = nil })
local bytes = acc:serialize()
assert(bytes == '\9' .. authority.bytes .. string.pack('<I8', 7) .. '\4\0\0\0lamp' .. '\0',
    'counter bytes (tag = none)')
local acc2 = counter.new({ authority = authority, count = 7, label = 'lamp', tag = 11 })
local bytes2 = acc2:serialize()
assert(bytes2 == '\9' .. authority.bytes .. string.pack('<I8', 7) .. '\4\0\0\0lamp' .. '\1\11\0\0\0',
    'counter bytes (tag = some)')
local back = counter.deserialize(bytes2)
assert(back.discriminator == 9 and back.count == 7 and back.label == 'lamp' and back.tag == 11, 'counter round trip')
local back_none = counter.deserialize(bytes)
assert(back_none.tag == nil, 'option none round trip')
assert(counter.DISCRIMINATOR == '\9', 'account discriminator constant')

-- ---------------------------------------------------------------------------
-- PDA helper (vector generated with @solana/web3.js findProgramAddressSync)
-- ---------------------------------------------------------------------------
local address, bump = counter.find_counter_address(authority)
assert(address:to_base58() == 'Ezph9Da7tfeGaQiHAugvvnWo3qNYKNRLKy1K9YsvSCKV',
    'counter pda address: got ' .. address:to_base58())
assert(bump == 255, 'counter pda bump')

-- ---------------------------------------------------------------------------
-- Instruction: omitted discriminator + data enum arg + optional arg default
-- ---------------------------------------------------------------------------
local counter_pk = address
local ix = do_thing.build({ counter = counter_pk, payer = authority }, { command = command.Move({ x = 1, y = 1 }) })
assert(ix.data == '\1' .. '\1' .. string.pack('<i4', 1) .. string.pack('<i4', 1) .. string.pack('<I2', 3),
    'do_thing data with defaulted speed')
local ix2 = do_thing.build({ counter = counter_pk, payer = authority },
    { command = command.PING, speed = 9 })
assert(ix2.data == '\1\0' .. string.pack('<I2', 9), 'do_thing data with explicit speed')
-- 'either' signers are treated as non-signers in the builder.
assert(ix.accounts[2].is_signer == false and ix.accounts[2].is_writable == true, 'payer meta')
assert(ix.program_id == programs.KITCHEN_SINK_PROGRAM_ID, 'program id')

-- Args round trip (discriminator is consumed, not exposed).
local args = do_thing.deserialize_args(ix.data)
assert(args.discriminator == nil, 'omitted arg is not exposed')
assert(args.command.variant_name == 'Move' and args.command.x == 1, 'enum arg round trip')
assert(args.speed == 3, 'optional arg round trip')

-- Missing accounts/arguments fail with errors prefixed by the program name.
local ok_acc, err_acc = pcall(do_thing.build, { counter = counter_pk }, { command = command.PING })
assert(not ok_acc and err_acc:find("kitchen_sink: missing account 'payer'", 1, true), 'missing account error')
local ok_arg, err_arg = pcall(do_thing.build, { counter = counter_pk, payer = authority }, {})
assert(not ok_arg and err_arg:find("kitchen_sink: missing argument 'command'", 1, true), 'missing argument error')

-- ---------------------------------------------------------------------------
-- Errors
-- ---------------------------------------------------------------------------
assert(errors.BAD_THING == 6000, 'error constant')
assert(errors.get_message(6000) == 'Bad thing happened.', 'error message')

-- borsh sanity for option of bool false (regression guard: false ~= nil)
assert(borsh.encode(borsh.option(borsh.bool), false) == '\1\0', 'option some(false)')

print('kitchen-sink smoke test passed')
