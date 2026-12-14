-- Inside Herdr, send web addresses and browser-viewable files to the docked browser
-- (`herdr-browser open --show`) instead of the system default (Chrome).
-- Everything that opens through vim.ui.open follows: gx, oil's gx, telescope's <C-o>, <leader>o.
-- Other files (.docx, .xlsx) and anything outside Herdr keep the system default.

if not vim.env.HC_TERMINAL_SOCKET or vim.fn.executable("herdr-browser") == 0 then
	return
end

local system_open = vim.ui.open

local browser_exts = {
	html = true, htm = true, pdf = true, md = true, svg = true,
	png = true, jpg = true, jpeg = true, gif = true, webp = true,
	txt = true, json = true,
}

local function for_browser(target)
	if target:match("^https?://") or target:match("^file://") then
		return true
	end
	local path = vim.fn.fnamemodify(vim.fn.expand(target), ":p")
	local ext = path:match("%.([%w]+)$")
	return vim.fn.filereadable(path) == 1 and ext ~= nil and browser_exts[ext:lower()] == true
end

vim.ui.open = function(target, opts)
	if type(target) ~= "string" or not for_browser(target) then
		return system_open(target, opts)
	end
	if not target:match("^%a[%w+.-]*://") then
		target = vim.fn.fnamemodify(vim.fn.expand(target), ":p")
	end
	local cmd = { "herdr-browser", "open", target, "--show" }
	local job = vim.system(cmd, { text = true }, function(result)
		if result.code ~= 0 then
			vim.schedule(function()
				vim.notify("herdr-browser: " .. vim.trim(result.stderr or ""), vim.log.levels.WARN)
			end)
		end
	end)
	return job, nil
end
