-- Parses the LuaCov report (luacov.report.out) produced by the e2e suite and
-- enforces the generated-Lua coverage threshold.
--
-- The shared runtime files (shared/*.lua) are byte-identical across all five
-- generated fixture trees; the kitchen-sink copy is the one the conformance
-- runner, the kitchen-sink smoke test and e2e/runtime_test.lua exercise, so
-- the >= 90% line-coverage gate applies to that tree's shared/ files. The
-- full per-file report for every generated tree is printed for reference.
--
-- Run from the package root after generating luacov.report.out:
--   lua e2e/check_coverage.lua

local THRESHOLD = 90.0
local REPORT_PATH = 'luacov.report.out'
local GATED_PATTERN = 'kitchen%-sink/generated/shared/'

local file = io.open(REPORT_PATH, 'r')
if file == nil then
    io.stderr:write('coverage: ' .. REPORT_PATH .. ' not found; run e2e/test.sh with luacov installed\n')
    os.exit(1)
end

local entries = {}
local in_summary = false
for line in file:lines() do
    if line:match('^Summary') then
        in_summary = true
    elseif in_summary then
        local name, hits, missed, pct = line:match('^(%S+%.lua)%s+(%d+)%s+(%d+)%s+([%d%.]+)%%%s*$')
        if name ~= nil then
            entries[#entries + 1] = {
                file = name,
                hits = tonumber(hits),
                missed = tonumber(missed),
                pct = tonumber(pct),
            }
        end
    end
end
file:close()

if #entries == 0 then
    io.stderr:write('coverage: no per-file entries found in ' .. REPORT_PATH .. '\n')
    os.exit(1)
end

table.sort(entries, function(a, b)
    return a.file < b.file
end)

local function percentage(hits, missed)
    local total = hits + missed
    if total == 0 then
        return 100.0
    end
    return hits * 100.0 / total
end

print('generated-Lua line coverage (full generated tree):')
local total_hits, total_missed = 0, 0
for _, entry in ipairs(entries) do
    total_hits = total_hits + entry.hits
    total_missed = total_missed + entry.missed
    print(string.format('  %7.2f%%  %4d/%4d  %s', entry.pct, entry.hits, entry.hits + entry.missed, entry.file))
end
print(string.format('  %7.2f%%  %4d/%4d  TOTAL', percentage(total_hits, total_missed), total_hits,
    total_hits + total_missed))

print(string.format('gated files (%s, threshold %.0f%%):', GATED_PATTERN:gsub('%%', ''), THRESHOLD))
local failures = {}
local gated_hits, gated_missed, gated_count = 0, 0, 0
for _, entry in ipairs(entries) do
    if entry.file:match(GATED_PATTERN) then
        gated_count = gated_count + 1
        gated_hits = gated_hits + entry.hits
        gated_missed = gated_missed + entry.missed
        local marker = ' '
        if entry.pct < THRESHOLD then
            marker = '!'
            failures[#failures + 1] = entry
        end
        print(string.format(' %s%7.2f%%  %s', marker, entry.pct, entry.file))
    end
end

if gated_count == 0 then
    io.stderr:write('coverage: no gated shared/ runtime files found in the report\n')
    os.exit(1)
end
print(string.format('gated shared/ runtime aggregate: %.2f%%', percentage(gated_hits, gated_missed)))

if #failures > 0 then
    io.stderr:write('coverage: generated shared/ runtime files below the threshold:\n')
    for _, entry in ipairs(failures) do
        io.stderr:write(string.format('  %.2f%% < %.0f%%: %s\n', entry.pct, THRESHOLD, entry.file))
    end
    os.exit(1)
end

print('generated-Lua coverage gate passed')
