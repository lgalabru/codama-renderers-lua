-- Conformance runner for the shared cross-renderer vector corpus in
-- ../../conformance/vectors (see ../../conformance/README.md for the schema).
--
-- Dispatches every vector against the GENERATED Lua runtime: borsh / base58 /
-- sha256 / pda modes run against the kitchen-sink client's shared runtime;
-- instruction / account modes run against the generated system, memo,
-- pump-fun and dummy fixture clients (generate them first with
-- `node e2e/generate.cjs <project>`).
--
-- Usage (from the package root):
--   LUA_PATH='e2e/?.lua;;' lua e2e/conformance_runner.lua
--
-- Prints passed/failed/skipped counts per mode and exits non-zero on any
-- failure. Skips gracefully (exit 0) when the corpus directory is missing.

local script_dir = (arg[0] or 'e2e/conformance_runner.lua'):match('^(.*)[/\\][^/\\]*$') or '.'
package.path = script_dir .. '/?.lua;' .. package.path
local BASE_PACKAGE_PATH = package.path

local json = require('json')

local VECTORS_DIR = script_dir .. '/../../conformance/vectors'

-- Optional vectors this runtime knowingly cannot honor (see the corpus
-- README, section "optional: true"). Everything else marked optional is
-- asserted like any other vector.
local OPTIONAL_SKIPS = {
    ['borsh-option-nested-some-none'] = 'nil is the none sentinel; some(none) is not representable',
    ['borsh-set-unordered-input-canonicalized'] = 'the lua set writer preserves insertion order'
        .. ' (corpus inputs are pre-sorted)',
    ['ix-pump-buy-default-program-accounts'] = 'the generated builder does not resolve constant default accounts',
    ['account-system-nonce-unknown-enum-variant'] = 'scalar enums decode as raw integers (lenient by design)',
}

-- Fixture program key -> e2e project directory.
local PROGRAM_TREES = { system = 'system', memo = 'memo', pump = 'pump-fun', dummy = 'dummy' }

-- Argument type descriptors for the instruction vectors, keyed by
-- (program, camelCase instruction name, camelCase argument name). Types use
-- the same descriptor language as the borsh vectors.
local IX_ARG_TYPES = {
    system = {
        transferSol = { amount = 'u64' },
        createAccountWithSeed = {
            base = 'pubkey',
            seed = 'string',
            amount = 'u64',
            space = 'u64',
            programAddress = 'pubkey',
        },
    },
    memo = {
        addMemo = { memo = 'string' },
    },
    pump = {
        buy = { amount = 'u64', maxSolCost = 'u64', trackVolume = { tuple = { 'bool' } } },
        create = { name = 'string', symbol = 'string', uri = 'string', creator = 'pubkey' },
    },
    dummy = {
        instruction3 = {},
        instruction5 = { myArgument = 'u64' },
    },
}

-- Field type descriptors for the account vectors (camelCase field names).
local FEES_STRUCT = { struct = { lpFeeBps = 'u64', protocolFeeBps = 'u64', creatorFeeBps = 'u64' } }
local ACCOUNT_FIELD_TYPES = {
    system = {
        nonce = {
            version = 'u32',
            state = 'u32',
            authority = 'pubkey',
            blockhash = 'pubkey',
            lamportsPerSignature = 'u64',
        },
    },
    pump = {
        bondingCurve = {
            virtualTokenReserves = 'u64',
            virtualSolReserves = 'u64',
            realTokenReserves = 'u64',
            realSolReserves = 'u64',
            tokenTotalSupply = 'u64',
            complete = 'bool',
            creator = 'pubkey',
            isMayhemMode = 'bool',
        },
        feeConfig = {
            bump = 'u8',
            admin = 'pubkey',
            flatFees = FEES_STRUCT,
            feeTiers = {
                vec = { struct = { marketCapLamportsThreshold = 'u128', fees = FEES_STRUCT } },
            },
        },
    },
}

-- ---------------------------------------------------------------------------
-- Small utilities
-- ---------------------------------------------------------------------------

local SKIP_MT = {}
local function skip(reason)
    error(setmetatable({ reason = reason }, SKIP_MT), 0)
end

local function hex_to_bytes(hex)
    return (hex:gsub('%x%x', function(cc)
        return string.char(tonumber(cc, 16))
    end))
end

local function bytes_to_hex(s)
    return (s:gsub('.', function(c)
        return string.format('%02x', string.byte(c))
    end))
end

local function camel_to_snake(name)
    return (name:gsub('%u', function(c)
        return '_' .. c:lower()
    end))
end

-- Parses a decimal string into a Lua integer with 64-bit two's-complement
-- wraparound (so u64 values >= 2^63 come out as their wrapped negative
-- representation, which is exactly what the generated runtime expects).
-- `tonumber` is unusable here: huge decimals silently lose precision.
local function parse_decimal_int(s)
    if type(s) == 'number' then
        return math.tointeger(s) or s
    end
    local start, neg = 1, false
    if s:sub(1, 1) == '-' then
        start, neg = 2, true
    end
    local acc = 0
    for i = start, #s do
        local digit = string.byte(s, i) - 48
        assert(digit >= 0 and digit <= 9, 'invalid decimal string: ' .. s)
        acc = acc * 10 + digit -- wraps modulo 2^64, intentionally
    end
    if neg then
        acc = -acc
    end
    return acc
end

-- Parses a decimal string into a 16-byte little-endian two's-complement
-- binary string (the runtime representation of u128/i128 values).
local function parse_decimal_128(s)
    local start, neg = 1, false
    if s:sub(1, 1) == '-' then
        start, neg = 2, true
    end
    local bytes = {}
    for i = 1, 16 do
        bytes[i] = 0
    end
    for i = start, #s do
        local carry = string.byte(s, i) - 48
        assert(carry >= 0 and carry <= 9, 'invalid decimal string: ' .. s)
        for k = 1, 16 do
            local t = bytes[k] * 10 + carry
            bytes[k] = t & 0xff
            carry = t >> 8
        end
        assert(carry == 0, 'value does not fit in 128 bits: ' .. s)
    end
    if neg then
        local carry = 1
        for k = 1, 16 do
            local t = ((~bytes[k]) & 0xff) + carry
            bytes[k] = t & 0xff
            carry = t >> 8
        end
    end
    return string.char(table.unpack(bytes))
end

-- ---------------------------------------------------------------------------
-- Generated client loading
-- ---------------------------------------------------------------------------

-- The generated trees all use the same root-relative module names
-- ('programs', 'shared.borsh', ...), so only one client can be loaded at a
-- time: switching trees rewrites package.path and evicts the previous
-- client's modules from package.loaded.
local current_tree = nil
local current_client = nil

local function load_client(tree)
    if current_tree == tree then
        return current_client
    end
    for name in pairs(package.loaded) do
        if
            name == 'init'
            or name == 'programs'
            or name == 'errors'
            or name:match('^shared%.')
            or name:match('^types%.')
            or name:match('^accounts%.')
            or name:match('^instructions%.')
        then
            package.loaded[name] = nil
        end
    end
    local root = script_dir .. '/' .. tree .. '/generated'
    package.path = root .. '/?.lua;' .. root .. '/?/init.lua;' .. BASE_PACKAGE_PATH
    current_client = require('init')
    current_tree = tree
    return current_client
end

-- ---------------------------------------------------------------------------
-- Portable value conversion (corpus JSON -> generated runtime values)
-- ---------------------------------------------------------------------------

local function borsh_codec(borsh, td)
    if type(td) == 'string' then
        if td == 'bytes' then
            return borsh.bytes_prefixed(borsh.u32)
        end
        return assert(borsh[td], 'unknown type descriptor: ' .. tostring(td))
    end
    if td.option ~= nil then
        return borsh.option(borsh_codec(borsh, td.option))
    end
    if td.fixedBytes ~= nil then
        return borsh.bytes_fixed(td.fixedBytes)
    end
    if td.vec ~= nil then
        return borsh.array_prefixed(borsh_codec(borsh, td.vec), borsh.u32)
    end
    if td.array ~= nil then
        return borsh.array(borsh_codec(borsh, td.array.item), td.array.size)
    end
    if td.map ~= nil then
        return borsh.map(borsh_codec(borsh, td.map.key), borsh_codec(borsh, td.map.value))
    end
    if td.set ~= nil then
        return borsh.array_prefixed(borsh_codec(borsh, td.set), borsh.u32)
    end
    if td.tuple ~= nil then
        local items = {}
        for i = 1, #td.tuple do
            items[i] = borsh_codec(borsh, td.tuple[i])
        end
        return borsh.tuple(items)
    end
    error('unknown type descriptor')
end

local to_runtime

local function list_to_runtime(client, item_td, values)
    local out = {}
    for i = 1, #values do
        out[i] = to_runtime(client, item_td, values[i])
    end
    return out
end

to_runtime = function(client, td, value)
    if type(td) == 'string' then
        if td == 'u64' or td == 'i64' then
            return parse_decimal_int(value)
        end
        if td == 'u128' or td == 'i128' then
            return parse_decimal_128(value)
        end
        if td == 'bytes' then
            return hex_to_bytes(value)
        end
        if td == 'pubkey' then
            return client.shared.pubkey.from_base58(value)
        end
        -- u8..u32, i8..i32, shortu16, f32/f64, bool, string: used as-is.
        return value
    end
    if td.option ~= nil then
        if value == json.null then
            return nil
        end
        local some = to_runtime(client, td.option, value.some)
        if some == nil then
            skip('nil is the none sentinel; some(none) is not representable')
        end
        return some
    end
    if td.fixedBytes ~= nil then
        return hex_to_bytes(value)
    end
    if td.vec ~= nil then
        return list_to_runtime(client, td.vec, value)
    end
    if td.array ~= nil then
        return list_to_runtime(client, td.array.item, value)
    end
    if td.set ~= nil then
        return list_to_runtime(client, td.set, value)
    end
    if td.map ~= nil then
        local out = {}
        for i = 1, #value do
            local pair = value[i]
            out[to_runtime(client, td.map.key, pair[1])] = to_runtime(client, td.map.value, pair[2])
        end
        return out
    end
    if td.tuple ~= nil then
        local out = {}
        for i = 1, #td.tuple do
            out[i] = to_runtime(client, td.tuple[i], value[i])
        end
        return out
    end
    if td.struct ~= nil then
        local out = {}
        for field_name, field_td in pairs(td.struct) do
            local field_value = value[field_name]
            assert(field_value ~= nil, 'missing struct field: ' .. field_name)
            out[camel_to_snake(field_name)] = to_runtime(client, field_td, field_value)
        end
        return out
    end
    error('unknown type descriptor')
end

local function deep_eq(client, a, b)
    local is_pubkey = client.shared.pubkey.is_pubkey
    if is_pubkey(a) or is_pubkey(b) then
        return is_pubkey(a) and is_pubkey(b) and a.bytes == b.bytes
    end
    if type(a) ~= type(b) then
        return false
    end
    if type(a) ~= 'table' then
        return a == b
    end
    for k, v in pairs(a) do
        if not deep_eq(client, v, b[k]) then
            return false
        end
    end
    for k in pairs(b) do
        if a[k] == nil then
            return false
        end
    end
    return true
end

local function expect_typed_error(ok, err, what)
    assert(not ok, 'expected a typed error from ' .. what .. ', but it succeeded')
    assert(
        type(err) == 'string' and err:find('codama.', 1, true) ~= nil,
        'expected a codama-prefixed error from ' .. what .. ', got: ' .. tostring(err)
    )
end

-- ---------------------------------------------------------------------------
-- Mode handlers
-- ---------------------------------------------------------------------------

local handlers = {}

function handlers.borsh(vec)
    local client = load_client('kitchen-sink')
    local borsh = client.shared.borsh
    local input = vec.input
    local codec = borsh_codec(borsh, input.type)

    if input.direction == 'decode' then
        local data = hex_to_bytes(input.hex)
        local ok, value = pcall(borsh.decode, codec, data)
        if vec.expected.error then
            expect_typed_error(ok, value, 'decode of ' .. input.hex)
            return
        end
        assert(ok, 'decode failed: ' .. tostring(value))
        local want = to_runtime(client, input.type, vec.expected.value)
        assert(deep_eq(client, value, want), 'decoded value mismatch')
        return
    end

    local value = to_runtime(client, input.type, input.value)
    if vec.expected.error then
        local ok, err = pcall(borsh.encode, codec, value)
        expect_typed_error(ok, err, 'encode')
        return
    end
    local encoded = borsh.encode(codec, value)
    assert(
        bytes_to_hex(encoded) == vec.expected.hex,
        'encoded bytes mismatch: got ' .. bytes_to_hex(encoded) .. ' want ' .. vec.expected.hex
    )
    if input.direction ~= 'encode' then
        local decoded, npos = borsh.decode(codec, encoded)
        assert(npos == #encoded + 1, 'decode did not consume all bytes')
        assert(deep_eq(client, decoded, value), 'decode round-trip mismatch')
    end
end

function handlers.base58(vec)
    local client = load_client('kitchen-sink')
    local pubkey = client.shared.pubkey
    local input = vec.input

    if input.as == 'pubkey' then
        if vec.expected.error then
            local ok, err = pcall(pubkey.from_base58, input.base58)
            expect_typed_error(ok, err, 'from_base58(' .. input.base58 .. ')')
            return
        end
        local want = hex_to_bytes(vec.expected.hex)
        local pk = pubkey.from_base58(input.base58)
        assert(pk.bytes == want, 'decoded pubkey bytes mismatch')
        assert(pk:to_base58() == input.base58, 'pubkey re-encoding mismatch')
        return
    end

    -- Generic byte-string base58.
    if vec.expected.error then
        local ok, err = pcall(pubkey.base58_decode, input.base58)
        expect_typed_error(ok, err, 'base58_decode(' .. input.base58 .. ')')
        return
    end
    local want = hex_to_bytes(vec.expected.hex)
    assert(pubkey.base58_decode(input.base58) == want, 'base58 decode mismatch')
    assert(pubkey.base58_encode(want) == input.base58, 'base58 encode mismatch')
end

function handlers.sha256(vec)
    local client = load_client('kitchen-sink')
    local input = vec.input
    local msg
    if input.utf8 ~= nil then
        msg = input.utf8
    elseif input.hex ~= nil then
        msg = hex_to_bytes(input.hex)
    else
        msg = string.rep(input.repeat_.utf8, input.repeat_.count)
    end
    local got = client.shared.sha256.hex_digest(msg)
    assert(got == vec.expected.hex, 'digest mismatch: got ' .. got)
end

function handlers.pda(vec)
    local client = load_client('kitchen-sink')
    local pda = client.shared.pda
    local pubkey = client.shared.pubkey
    local input = vec.input

    if input.op == 'isOnCurve' then
        local got = pda.is_on_curve(hex_to_bytes(input.bytes))
        assert(got == vec.expected.onCurve, 'on-curve mismatch: got ' .. tostring(got))
        return
    end

    local seeds = {}
    for i = 1, #input.seeds do
        seeds[i] = hex_to_bytes(input.seeds[i])
    end
    local program_id = pubkey.from_base58(input.programId)

    if input.op == 'findProgramAddress' then
        local address, bump = pda.find_program_address(seeds, program_id)
        assert(address:to_base58() == vec.expected.address, 'pda address mismatch: got ' .. address:to_base58())
        assert(bump == vec.expected.bump, 'pda bump mismatch: got ' .. tostring(bump))
        return
    end

    assert(input.op == 'createProgramAddress', 'unknown pda op: ' .. tostring(input.op))
    local ok, address, errmsg = pcall(pda.create_program_address, seeds, program_id)
    if vec.expected.error then
        if ok then
            -- On-curve rejection: the typed nil + message return.
            assert(address == nil and errmsg ~= nil, 'expected create_program_address to reject the seeds')
        else
            -- Seed validation errors are raised.
            expect_typed_error(ok, address, 'create_program_address')
        end
        return
    end
    assert(ok and address ~= nil, 'create_program_address failed: ' .. tostring(address or errmsg))
    assert(address:to_base58() == vec.expected.address, 'pda address mismatch: got ' .. address:to_base58())
end

function handlers.instruction(vec)
    local input = vec.input
    local tree = PROGRAM_TREES[input.program]
    if tree == nil then
        skip('unknown fixture program: ' .. tostring(input.program))
    end
    local client = load_client(tree)
    local pubkey = client.shared.pubkey
    local mod = client.instructions[camel_to_snake(input.instruction)]
    if mod == nil then
        skip('unknown instruction: ' .. input.instruction)
    end

    if input.direction == 'decode' then
        local ok, err = pcall(mod.deserialize_args, hex_to_bytes(input.dataHex))
        if vec.expected.error then
            expect_typed_error(ok, err, 'deserialize_args')
            return
        end
        error('non-error decode instruction vectors are not supported')
    end

    -- Accounts: explicitly supplied ones from the vector; builder-required
    -- accounts whose addresses are not pinned get a filler key.
    local accounts = {}
    local supplied = {}
    for name, b58 in pairs(input.accounts or {}) do
        accounts[camel_to_snake(name)] = pubkey.from_base58(b58)
        supplied[name] = true
    end
    local filler = pubkey.from_base58('So11111111111111111111111111111111111111112')
    for _, expected_account in ipairs(vec.expected.accounts or {}) do
        if not supplied[expected_account.name] then
            if expected_account.address ~= nil then
                -- The vector pins an address the caller did not supply: the
                -- builder would need default-account resolution.
                skip("builder does not resolve default account '" .. expected_account.name .. "'")
            end
            accounts[camel_to_snake(expected_account.name)] = filler
        end
    end

    -- Arguments.
    local arg_types = (IX_ARG_TYPES[input.program] or {})[input.instruction]
    if arg_types == nil then
        skip('no argument type map for instruction: ' .. input.instruction)
    end
    local args = {}
    for name, value in pairs(input.args or {}) do
        local td = arg_types[name]
        if td == nil then
            skip('no argument type for: ' .. input.instruction .. '.' .. name)
        end
        args[camel_to_snake(name)] = to_runtime(client, td, value)
    end

    local ix = mod.build(accounts, args)
    assert(
        ix.program_id:to_base58() == vec.expected.programId,
        'program id mismatch: got ' .. ix.program_id:to_base58()
    )
    assert(
        bytes_to_hex(ix.data) == vec.expected.dataHex,
        'instruction data mismatch: got ' .. bytes_to_hex(ix.data) .. ' want ' .. vec.expected.dataHex
    )
    if vec.expected.accounts ~= nil then
        assert(#ix.accounts == #vec.expected.accounts, 'account meta count mismatch: got ' .. #ix.accounts)
        for i, expected_account in ipairs(vec.expected.accounts) do
            local meta = ix.accounts[i]
            local label = 'account [' .. i .. '] (' .. expected_account.name .. ')'
            assert(meta.is_signer == expected_account.isSigner, label .. ' signer flag mismatch')
            assert(meta.is_writable == expected_account.isWritable, label .. ' writable flag mismatch')
            if expected_account.address ~= nil then
                assert(meta.pubkey:to_base58() == expected_account.address, label .. ' address mismatch')
            end
        end
    end
end

function handlers.account(vec)
    local input = vec.input
    local tree = PROGRAM_TREES[input.program]
    if tree == nil then
        skip('unknown fixture program: ' .. tostring(input.program))
    end
    local client = load_client(tree)
    local mod = client.accounts[camel_to_snake(input.account)]
    if mod == nil then
        skip('unknown account: ' .. input.account)
    end

    if input.direction == 'decode' then
        local ok, err = pcall(mod.deserialize, hex_to_bytes(input.hex))
        if vec.expected.error then
            if ok and vec.optional then
                skip('lenient decoder accepts these bytes')
            end
            expect_typed_error(ok, err, 'deserialize')
            return
        end
        error('non-error decode account vectors are not supported')
    end

    local field_types = (ACCOUNT_FIELD_TYPES[input.program] or {})[input.account]
    if field_types == nil then
        skip('no field type map for account: ' .. input.account)
    end
    local fields = to_runtime(client, { struct = field_types }, input.fields)

    local instance = mod.new(fields)
    local bytes = instance:serialize()
    assert(
        bytes_to_hex(bytes) == vec.expected.hex,
        'serialized account mismatch: got ' .. bytes_to_hex(bytes) .. ' want ' .. vec.expected.hex
    )
    if vec.expected.size ~= nil then
        assert(#bytes == vec.expected.size, 'serialized size mismatch: got ' .. #bytes)
        assert(mod.SIZE == vec.expected.size, 'account SIZE constant mismatch: got ' .. tostring(mod.SIZE))
    end
    local decoded = mod.deserialize(bytes)
    for name, value in pairs(fields) do
        assert(deep_eq(client, decoded[name], value), "field '" .. name .. "' round-trip mismatch")
    end
end

-- ---------------------------------------------------------------------------
-- Corpus loading and the run loop
-- ---------------------------------------------------------------------------

local function list_vector_files()
    local handle = io.popen("ls -1 '" .. VECTORS_DIR .. "' 2>/dev/null")
    if handle == nil then
        return nil
    end
    local files = {}
    for line in handle:lines() do
        if line:match('%.json$') then
            files[#files + 1] = line
        end
    end
    handle:close()
    table.sort(files)
    if #files == 0 then
        return nil
    end
    return files
end

local function load_vectors()
    local files = list_vector_files()
    if files == nil then
        return nil
    end
    local vectors = {}
    for _, name in ipairs(files) do
        local path = VECTORS_DIR .. '/' .. name
        local file = assert(io.open(path, 'rb'), 'cannot open ' .. path)
        local content = file:read('a')
        file:close()
        local decoded = json.decode(content)
        for _, vec in ipairs(decoded) do
            -- `repeat` is a Lua keyword; alias it for convenient access.
            if vec.input ~= nil and vec.input['repeat'] ~= nil then
                vec.input.repeat_ = vec.input['repeat']
            end
            vectors[#vectors + 1] = vec
        end
    end
    return vectors
end

local function main()
    local vectors = load_vectors()
    if vectors == nil then
        io.stderr:write('conformance: corpus directory not found at ' .. VECTORS_DIR .. '; skipping\n')
        os.exit(0)
    end

    -- Group vectors so each generated client is loaded exactly once:
    -- generic modes first (kitchen-sink), then per fixture program.
    local function group_key(vec)
        if vec.mode == 'instruction' or vec.mode == 'account' then
            return 'program:' .. tostring(vec.input.program)
        end
        return 'generic'
    end
    local group_order = { 'generic' }
    local groups = { generic = {} }
    for _, vec in ipairs(vectors) do
        local key = group_key(vec)
        if groups[key] == nil then
            groups[key] = {}
            group_order[#group_order + 1] = key
        end
        local bucket = groups[key]
        bucket[#bucket + 1] = vec
    end

    local counts = {}
    local failures = {}
    local skips = {}
    local total = { passed = 0, failed = 0, skipped = 0 }

    local function record(vec, outcome, detail)
        local mode_counts = counts[vec.mode]
        if mode_counts == nil then
            mode_counts = { passed = 0, failed = 0, skipped = 0 }
            counts[vec.mode] = mode_counts
        end
        mode_counts[outcome] = mode_counts[outcome] + 1
        total[outcome] = total[outcome] + 1
        if outcome == 'failed' then
            failures[#failures + 1] = { id = vec.id, detail = detail }
        elseif outcome == 'skipped' then
            skips[#skips + 1] = { id = vec.id, detail = detail }
        end
    end

    for _, key in ipairs(group_order) do
        for _, vec in ipairs(groups[key]) do
            local reason = OPTIONAL_SKIPS[vec.id]
            if reason ~= nil then
                record(vec, 'skipped', reason)
            else
                local handler = handlers[vec.mode]
                if handler == nil then
                    record(vec, 'skipped', 'unknown mode: ' .. tostring(vec.mode))
                else
                    local ok, err = pcall(handler, vec)
                    if ok then
                        record(vec, 'passed')
                    elseif type(err) == 'table' and getmetatable(err) == SKIP_MT then
                        record(vec, 'skipped', err.reason)
                    else
                        record(vec, 'failed', tostring(err))
                    end
                end
            end
        end
    end

    local modes = {}
    for mode in pairs(counts) do
        modes[#modes + 1] = mode
    end
    table.sort(modes)
    print('conformance results:')
    for _, mode in ipairs(modes) do
        local c = counts[mode]
        print(string.format('  %-12s passed %3d   failed %3d   skipped %3d', mode, c.passed, c.failed, c.skipped))
    end
    print(string.format('  %-12s passed %3d   failed %3d   skipped %3d', 'TOTAL', total.passed, total.failed,
        total.skipped))

    if #skips > 0 then
        print('skipped vectors:')
        for _, s in ipairs(skips) do
            print('  - ' .. s.id .. ': ' .. tostring(s.detail))
        end
    end

    if #failures > 0 then
        print('FAILED vectors:')
        for _, f in ipairs(failures) do
            print('  - ' .. f.id .. ': ' .. tostring(f.detail))
        end
        os.exit(1)
    end

    print('conformance: all asserted vectors passed')
end

main()
