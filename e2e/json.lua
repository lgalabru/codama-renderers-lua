-- Minimal pure-Lua JSON *decoder* vendored for the e2e conformance runner
-- (Lua has no JSON support in its standard library). Decode only — the test
-- harness never needs to produce JSON. Loosely modeled on the public-domain
-- style of rxi/json.lua but written for this repository: strings (with all
-- escape sequences including \uXXXX surrogate pairs, decoded to UTF-8),
-- numbers, booleans, null, and arbitrarily nested arrays/objects.
--
-- JSON null decodes to the `M.null` sentinel (NOT nil) so that explicit
-- nulls remain observable inside tables.
local M = {}

M.null = setmetatable({}, {
    __tostring = function()
        return 'null'
    end,
})

local ESCAPES = {
    ['"'] = '"',
    ['\\'] = '\\',
    ['/'] = '/',
    b = '\b',
    f = '\f',
    n = '\n',
    r = '\r',
    t = '\t',
}

local function decode_error(str, pos, msg)
    local line, col = 1, 1
    for i = 1, pos - 1 do
        if string.byte(str, i) == 10 then
            line = line + 1
            col = 1
        else
            col = col + 1
        end
    end
    error(string.format('json: %s at line %d col %d', msg, line, col), 0)
end

local function skip_whitespace(str, pos)
    local _, last = string.find(str, '^[ \t\r\n]*', pos)
    return last + 1
end

-- Encodes a Unicode code point as UTF-8.
local function utf8_char(code)
    if code < 0x80 then
        return string.char(code)
    elseif code < 0x800 then
        return string.char(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    elseif code < 0x10000 then
        return string.char(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    end
    return string.char(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
    )
end

local decode_value

local function decode_string(str, pos)
    -- `pos` points at the opening quote.
    local parts = {}
    local i = pos + 1
    while true do
        local byte = string.byte(str, i)
        if byte == nil then
            decode_error(str, i, 'unterminated string')
        elseif byte == 34 then -- closing quote
            return table.concat(parts), i + 1
        elseif byte == 92 then -- backslash
            local esc = string.sub(str, i + 1, i + 1)
            if esc == 'u' then
                local hex = string.sub(str, i + 2, i + 5)
                if not string.match(hex, '^%x%x%x%x$') then
                    decode_error(str, i, 'invalid unicode escape')
                end
                local code = tonumber(hex, 16)
                i = i + 6
                if code >= 0xd800 and code <= 0xdbff then
                    -- High surrogate: a low surrogate escape must follow.
                    local lo_hex = string.match(str, '^\\u(%x%x%x%x)', i)
                    local lo = lo_hex and tonumber(lo_hex, 16)
                    if lo == nil or lo < 0xdc00 or lo > 0xdfff then
                        decode_error(str, i, 'invalid surrogate pair')
                    end
                    code = 0x10000 + (code - 0xd800) * 0x400 + (lo - 0xdc00)
                    i = i + 6
                end
                parts[#parts + 1] = utf8_char(code)
            else
                local mapped = ESCAPES[esc]
                if mapped == nil then
                    decode_error(str, i, 'invalid escape sequence')
                end
                parts[#parts + 1] = mapped
                i = i + 2
            end
        elseif byte < 0x20 then
            decode_error(str, i, 'control character in string')
        else
            -- Consume a run of plain characters at once.
            local last = i
            while true do
                local b = string.byte(str, last + 1)
                if b == nil or b == 34 or b == 92 or b < 0x20 then break end
                last = last + 1
            end
            parts[#parts + 1] = string.sub(str, i, last)
            i = last + 1
        end
    end
end

local function decode_number(str, pos)
    local slice = string.match(str, '^-?%d+%.?%d*[eE]?[+-]?%d*', pos)
    local value = slice and tonumber(slice)
    if value == nil then
        decode_error(str, pos, 'invalid number')
    end
    return value, pos + #slice
end

local function decode_array(str, pos)
    -- `pos` points at the opening bracket.
    local list = {}
    pos = skip_whitespace(str, pos + 1)
    if string.sub(str, pos, pos) == ']' then
        return list, pos + 1
    end
    while true do
        local value
        value, pos = decode_value(str, pos)
        list[#list + 1] = value
        pos = skip_whitespace(str, pos)
        local ch = string.sub(str, pos, pos)
        if ch == ']' then
            return list, pos + 1
        end
        if ch ~= ',' then
            decode_error(str, pos, "expected ',' or ']' in array")
        end
        pos = skip_whitespace(str, pos + 1)
    end
end

local function decode_object(str, pos)
    -- `pos` points at the opening brace.
    local obj = {}
    pos = skip_whitespace(str, pos + 1)
    if string.sub(str, pos, pos) == '}' then
        return obj, pos + 1
    end
    while true do
        if string.sub(str, pos, pos) ~= '"' then
            decode_error(str, pos, 'expected string key in object')
        end
        local key, value
        key, pos = decode_string(str, pos)
        pos = skip_whitespace(str, pos)
        if string.sub(str, pos, pos) ~= ':' then
            decode_error(str, pos, "expected ':' after object key")
        end
        pos = skip_whitespace(str, pos + 1)
        value, pos = decode_value(str, pos)
        obj[key] = value
        pos = skip_whitespace(str, pos)
        local ch = string.sub(str, pos, pos)
        if ch == '}' then
            return obj, pos + 1
        end
        if ch ~= ',' then
            decode_error(str, pos, "expected ',' or '}' in object")
        end
        pos = skip_whitespace(str, pos + 1)
    end
end

local LITERALS = {
    ['true'] = true,
    ['false'] = false,
    ['null'] = M.null,
}

decode_value = function(str, pos)
    local ch = string.sub(str, pos, pos)
    if ch == '"' then
        return decode_string(str, pos)
    end
    if ch == '{' then
        return decode_object(str, pos)
    end
    if ch == '[' then
        return decode_array(str, pos)
    end
    if ch == '-' or string.match(ch, '^%d$') then
        return decode_number(str, pos)
    end
    local literal = string.match(str, '^%a+', pos)
    if literal ~= nil and LITERALS[literal] ~= nil then
        return LITERALS[literal], pos + #literal
    end
    decode_error(str, pos, 'unexpected character')
end

-- Decodes a JSON document. Raises a `json:`-prefixed error on malformed input.
function M.decode(str)
    if type(str) ~= 'string' then
        error('json: decode expects a string, got ' .. type(str), 2)
    end
    local pos = skip_whitespace(str, 1)
    local value
    value, pos = decode_value(str, pos)
    pos = skip_whitespace(str, pos)
    if pos <= #str then
        decode_error(str, pos, 'trailing garbage')
    end
    return value
end

return M
