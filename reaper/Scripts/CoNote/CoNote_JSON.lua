-- CoNote_JSON.lua: minimal, zero-dependency JSON encoder/decoder for REAPER Lua 5.4.
local M = {}

local escape_map = {
  ['"']  = '\\"',
  ['\\'] = '\\\\',
  ['\b'] = '\\b',
  ['\f'] = '\\f',
  ['\n'] = '\\n',
  ['\r'] = '\\r',
  ['\t'] = '\\t',
}

local function encode_string(s)
  return '"' .. s:gsub('[%z\1-\31\\"]', function(c)
    return escape_map[c] or string.format('\\u%04x', c:byte())
  end) .. '"'
end

local function is_array(t)
  local n = 0
  for k in pairs(t) do
    if type(k) ~= 'number' or k < 1 or math.floor(k) ~= k then
      return false
    end
    if k > n then n = k end
  end
  return n == #t
end

local function encode_val(v)
  local tv = type(v)
  if v == nil then return 'null'
  elseif tv == 'boolean' then return v and 'true' or 'false'
  elseif tv == 'number' then
    if v ~= v or v == math.huge or v == -math.huge then return 'null' end
    if math.type and math.type(v) == 'integer' then return tostring(v) end
    return string.format('%.14g', v)
  elseif tv == 'string' then return encode_string(v)
  elseif tv == 'table' then
    if next(v) == nil then
      return (v._is_object and '{}' or '[]')
    end
    if is_array(v) then
      local out = {}
      for i = 1, #v do out[i] = encode_val(v[i]) end
      return '[' .. table.concat(out, ',') .. ']'
    else
      local out = {}
      for k, val in pairs(v) do
        if k ~= '_is_object' and type(k) == 'string' then
          out[#out + 1] = encode_string(k) .. ':' .. encode_val(val)
        end
      end
      return '{' .. table.concat(out, ',') .. '}'
    end
  end
  error('CoNote_JSON: unsupported type ' .. tv)
end

function M.encode(v)
  return encode_val(v)
end

function M.object(t)
  t = t or {}
  t._is_object = true
  return t
end

-- ---------- decoder ---------------------------------------------------------

local function skip_ws(s, i)
  return s:match('^%s*()', i)
end

local parse_val

local function parse_string(s, i)
  i = i + 1 -- skip opening "
  local buf = {}
  local len = #s
  while i <= len do
    local c = s:sub(i, i)
    if c == '"' then
      return table.concat(buf), i + 1
    elseif c == '\\' then
      local n = s:sub(i + 1, i + 1)
      if n == '"' or n == '\\' or n == '/' then buf[#buf + 1] = n; i = i + 2
      elseif n == 'b' then buf[#buf + 1] = '\b'; i = i + 2
      elseif n == 'f' then buf[#buf + 1] = '\f'; i = i + 2
      elseif n == 'n' then buf[#buf + 1] = '\n'; i = i + 2
      elseif n == 'r' then buf[#buf + 1] = '\r'; i = i + 2
      elseif n == 't' then buf[#buf + 1] = '\t'; i = i + 2
      elseif n == 'u' then
        local hex = s:sub(i + 2, i + 5)
        local code = tonumber(hex, 16)
        if not code then error('CoNote_JSON: bad \\u escape at ' .. i) end
        buf[#buf + 1] = utf8.char(code)
        i = i + 6
      else
        error('CoNote_JSON: bad escape \\' .. n .. ' at ' .. i)
      end
    else
      local j = s:find('[\\"]', i) or (len + 1)
      buf[#buf + 1] = s:sub(i, j - 1)
      i = j
    end
  end
  error('CoNote_JSON: unterminated string')
end

local function parse_array(s, i)
  i = skip_ws(s, i + 1)
  local arr = {}
  if s:sub(i, i) == ']' then return arr, i + 1 end
  while true do
    local v
    v, i = parse_val(s, i)
    arr[#arr + 1] = v
    i = skip_ws(s, i)
    local c = s:sub(i, i)
    if c == ']' then return arr, i + 1 end
    if c ~= ',' then error('CoNote_JSON: expected , or ] at ' .. i) end
    i = skip_ws(s, i + 1)
  end
end

local function parse_object(s, i)
  i = skip_ws(s, i + 1)
  local obj = {}
  if s:sub(i, i) == '}' then return obj, i + 1 end
  while true do
    if s:sub(i, i) ~= '"' then error('CoNote_JSON: expected string key at ' .. i) end
    local k
    k, i = parse_string(s, i)
    i = skip_ws(s, i)
    if s:sub(i, i) ~= ':' then error('CoNote_JSON: expected : at ' .. i) end
    i = skip_ws(s, i + 1)
    local v
    v, i = parse_val(s, i)
    obj[k] = v
    i = skip_ws(s, i)
    local c = s:sub(i, i)
    if c == '}' then return obj, i + 1 end
    if c ~= ',' then error('CoNote_JSON: expected , or } at ' .. i) end
    i = skip_ws(s, i + 1)
  end
end

parse_val = function(s, i)
  i = skip_ws(s, i)
  local c = s:sub(i, i)
  if c == '"' then return parse_string(s, i)
  elseif c == '[' then return parse_array(s, i)
  elseif c == '{' then return parse_object(s, i)
  elseif s:sub(i, i + 3) == 'true' then return true, i + 4
  elseif s:sub(i, i + 4) == 'false' then return false, i + 5
  elseif s:sub(i, i + 3) == 'null' then return nil, i + 4
  else
    local num, next_i = s:match('^(-?%d+%.?%d*[eE]?[+-]?%d*)()', i)
    if num and #num > 0 then
      local n = tonumber(num)
      if n then return n, next_i end
    end
    error('CoNote_JSON: unexpected token at ' .. i .. ': ' .. s:sub(i, i + 16))
  end
end

function M.decode(s)
  local v, i = parse_val(s, 1)
  i = skip_ws(s, i)
  if i <= #s then error('CoNote_JSON: trailing characters at ' .. i) end
  return v
end

return M
