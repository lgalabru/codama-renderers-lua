-- Smoke test for the generated system program client.
-- Run with: LUA_PATH="e2e/system/generated/?.lua;e2e/system/generated/?/init.lua;;" lua e2e/system/smoke_test.lua

local client = require('init')
local borsh = client.shared.borsh
local pubkey = client.shared.pubkey
local pda = client.shared.pda
local sha256 = client.shared.sha256
local programs = client.programs
local transfer_sol = client.instructions.transfer_sol
local nonce = client.accounts.nonce
local nonce_state = client.types.nonce_state
local nonce_version = client.types.nonce_version
local errors = require('errors')

-- ---------------------------------------------------------------------------
-- Program ID
-- ---------------------------------------------------------------------------
assert(programs.PROGRAM_ID == pubkey.from_base58('11111111111111111111111111111111'), 'program id')
assert(programs.SYSTEM_PROGRAM_ID == programs.PROGRAM_ID, 'named program id')

-- ---------------------------------------------------------------------------
-- TransferSol instruction
-- ---------------------------------------------------------------------------
local source = pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
local destination = pubkey.from_base58('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
local amount = 1000000

local ix = transfer_sol.build({ source = source, destination = destination }, { amount = amount })

-- The system program TransferSol discriminator is the u32 value 2 (LE).
local expected_data = '\2\0\0\0' .. string.pack('<I8', amount)
assert(ix.data == expected_data, 'transfer_sol data bytes')
assert(transfer_sol.DISCRIMINATOR == '\2\0\0\0', 'transfer_sol discriminator constant')
assert(ix.program_id == programs.PROGRAM_ID, 'transfer_sol program id')
assert(#ix.accounts == 2, 'transfer_sol meta count')
assert(ix.accounts[1].pubkey == source, 'meta 1 pubkey')
assert(ix.accounts[1].is_signer == true, 'meta 1 signer')
assert(ix.accounts[1].is_writable == true, 'meta 1 writable')
assert(ix.accounts[2].pubkey == destination, 'meta 2 pubkey')
assert(ix.accounts[2].is_signer == false, 'meta 2 signer')
assert(ix.accounts[2].is_writable == true, 'meta 2 writable')

-- u64 values >= 2^63 are passed as their wrapped (negative) two's-complement
-- representation; the encoded bytes are still correct.
local max_ix = transfer_sol.build({ source = source, destination = destination }, { amount = 0xffffffffffffffff })
assert(max_ix.data == '\2\0\0\0' .. string.rep('\255', 8), 'transfer_sol u64 max amount')

-- Argument round trip.
local args = transfer_sol.deserialize_args(ix.data)
assert(args.amount == amount, 'transfer_sol args round trip')

-- ---------------------------------------------------------------------------
-- Nonce account round trip (serialize -> deserialize -> compare)
-- ---------------------------------------------------------------------------
local authority = pubkey.from_base58('Vote111111111111111111111111111111111111111')
local blockhash = pubkey.from_base58('SysvarRecentB1ockHashes11111111111111111111')
local account = nonce.new({
    version = nonce_version.CURRENT,
    state = nonce_state.INITIALIZED,
    authority = authority,
    blockhash = blockhash,
    lamports_per_signature = 5000,
})
local serialized = account:serialize()
assert(#serialized == nonce.SIZE, 'nonce serialized size matches account size (80)')
local decoded = nonce.deserialize(serialized)
assert(decoded.version == account.version, 'nonce version round trip')
assert(decoded.state == nonce_state.INITIALIZED, 'nonce state round trip')
assert(decoded.authority == authority, 'nonce authority round trip')
assert(decoded.blockhash == blockhash, 'nonce blockhash round trip')
assert(decoded.lamports_per_signature == 5000, 'nonce lamports round trip')
assert(decoded:serialize() == serialized, 'nonce re-serialization is stable')

-- ---------------------------------------------------------------------------
-- Errors
-- ---------------------------------------------------------------------------
assert(type(errors.get_message) == 'function', 'errors module')
assert(errors.get_message(errors.NONCE_NO_RECENT_BLOCKHASHES) ~= nil, 'error message lookup')

-- ---------------------------------------------------------------------------
-- base58
-- ---------------------------------------------------------------------------
local system_b58 = '11111111111111111111111111111111'
local decoded_pk = pubkey.from_base58(system_b58)
assert(decoded_pk.bytes == string.rep('\0', 32), 'base58 decode of the system program id')
assert(decoded_pk:to_base58() == system_b58, 'base58 round trip')
assert(pubkey.base58_decode(pubkey.base58_encode('hello world')) == 'hello world', 'base58 generic round trip')

-- ---------------------------------------------------------------------------
-- sha256 vectors
-- ---------------------------------------------------------------------------
assert(sha256.hex_digest('') == 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'sha256("")')
assert(sha256.hex_digest('abc') == 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256("abc")')

-- ---------------------------------------------------------------------------
-- PDA derivation vectors (generated with @solana/web3.js findProgramAddressSync)
-- ---------------------------------------------------------------------------
local function check_pda(seeds, program, expected_address, expected_bump)
    local address, bump = pda.find_program_address(seeds, pubkey.from_base58(program))
    assert(address:to_base58() == expected_address,
        'pda address mismatch: got ' .. address:to_base58() .. ' want ' .. expected_address)
    assert(bump == expected_bump, 'pda bump mismatch: got ' .. bump .. ' want ' .. expected_bump)
end

check_pda({ 'vault' }, '11111111111111111111111111111111',
    '58CDQ9Qgw1ZPedjaTtwrR2MSG4EmmguHSPE2bFtyfinD', 254)
check_pda({ 'vault', pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') },
    'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    'GpAyoYkFKLY8WaYhikv4YUn3FNzzTzvSp2sAx35Cz3te', 254)
check_pda({ 'metadata', '\1\2\3\4', 'pump' }, '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
    'sBvFxVvS2WaUNTiGC7KBzTFrhRWZTyNpRC2AgBRT8yo', 255)

-- create_program_address must fail (return nil) for on-curve results: a real
-- ed25519 public key is on the curve, so the curve check itself is exercised
-- via the is_on_curve helper.
assert(pda.is_on_curve(pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr').bytes), 'on-curve detection')

-- ---------------------------------------------------------------------------
-- Borsh option encoding
-- ---------------------------------------------------------------------------
assert(borsh.encode(borsh.option(borsh.u64), nil) == '\0', 'option none')
assert(borsh.encode(borsh.option(borsh.u64), 1) == '\1' .. string.pack('<I8', 1), 'option some')

-- ---------------------------------------------------------------------------
-- Defensive deserialization: clear, prefixed errors on truncated input
-- ---------------------------------------------------------------------------
local ok_trunc, err_trunc = pcall(borsh.decode, borsh.u64, '\1\2\3')
assert(not ok_trunc and err_trunc:find('codama.borsh: not enough bytes to read u64', 1, true),
    'truncated u64 read errors clearly')
local ok_acct, err_acct = pcall(nonce.deserialize, string.rep('\0', 5))
assert(not ok_acct and err_acct:find('codama.borsh: not enough bytes', 1, true),
    'truncated account read errors clearly')
local ok_missing, err_missing = pcall(transfer_sol.build, { source = source }, { amount = 1 })
assert(not ok_missing and err_missing:find("system: missing account 'destination'", 1, true),
    'missing account error is prefixed with the program name')

print('system smoke test passed')
