-- Smoke test for the generated pump-fun client (8-byte Anchor discriminators,
-- nested defined types, u128, fixed and prefixed arrays).
-- Run with: LUA_PATH="e2e/pump-fun/generated/?.lua;e2e/pump-fun/generated/?/init.lua;;" lua e2e/pump-fun/smoke_test.lua

local client = require('init')
local pubkey = client.shared.pubkey
local programs = client.programs
local buy = client.instructions.buy
local fee_config = client.accounts.fee_config
local fees = client.types.fees
local fee_tier = client.types.fee_tier
local option_bool = client.types.option_bool

-- ---------------------------------------------------------------------------
-- Buy instruction: 8-byte Anchor discriminator + args
-- ---------------------------------------------------------------------------
assert(buy.DISCRIMINATOR == 'f\006=\018\001\218\235\234', 'buy discriminator bytes (66063d1201daebea)')

local pk = pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
local accounts = {
    global = pk, fee_recipient = pk, mint = pk, bonding_curve = pk,
    associated_bonding_curve = pk, associated_user = pk, user = pk,
    system_program = pk, token_program = pk, creator_vault = pk,
    event_authority = pk, program = pk, global_volume_accumulator = pk,
    user_volume_accumulator = pk, fee_config = pk, fee_program = pk,
}
local ix = buy.build(accounts, { amount = 42, max_sol_cost = 99, track_volume = { true } })
assert(#ix.accounts == 16, 'buy meta count')
assert(ix.accounts[7].is_signer == true and ix.accounts[7].is_writable == true, 'user meta flags')
assert(ix.accounts[1].is_signer == false and ix.accounts[1].is_writable == false, 'global meta flags')
assert(ix.program_id == programs.PUMP_PROGRAM_ID, 'buy program id')
local expected = 'f\006=\018\001\218\235\234'
    .. string.pack('<I8', 42) .. string.pack('<I8', 99) .. '\1'
assert(ix.data == expected, 'buy data bytes')

-- OptionBool is a defined type alias for a single-item tuple of bool.
assert(option_bool.serialize({ false }) == '\0', 'option_bool tuple encoding')

-- Round trip the args.
local args = buy.deserialize_args(ix.data)
assert(args.amount == 42 and args.max_sol_cost == 99, 'buy args round trip')
assert(args.track_volume[1] == true, 'buy track_volume round trip')

-- ---------------------------------------------------------------------------
-- FeeConfig account: omitted discriminator, nested structs, u128, vec
-- ---------------------------------------------------------------------------
local tier = fee_tier.new({
    market_cap_lamports_threshold = string.rep('\1', 16), -- u128 as a 16-byte LE string
    fees = fees.new({ lp_fee_bps = 1, protocol_fee_bps = 2, creator_fee_bps = 3 }),
})
local config = fee_config.new({
    bump = 7,
    admin = pk,
    flat_fees = fees.new({ lp_fee_bps = 10, protocol_fee_bps = 20, creator_fee_bps = 30 }),
    fee_tiers = { tier, tier },
})
local serialized = config:serialize()
-- The omitted discriminator is always written even though it was not provided.
assert(string.sub(serialized, 1, 8) == fee_config.DISCRIMINATOR, 'fee_config discriminator prefix')

local decoded = fee_config.deserialize(serialized)
assert(decoded.discriminator == fee_config.DISCRIMINATOR, 'fee_config discriminator field')
assert(decoded.bump == 7, 'fee_config bump')
assert(decoded.admin == pk, 'fee_config admin')
assert(decoded.flat_fees.protocol_fee_bps == 20, 'fee_config nested struct')
assert(#decoded.fee_tiers == 2, 'fee_config vec length')
assert(decoded.fee_tiers[2].market_cap_lamports_threshold == string.rep('\1', 16), 'fee_config u128 round trip')
assert(decoded.fee_tiers[2].fees.creator_fee_bps == 3, 'fee_config deeply nested field')
assert(decoded:serialize() == serialized, 'fee_config re-serialization is stable')

print('pump-fun smoke test passed')
