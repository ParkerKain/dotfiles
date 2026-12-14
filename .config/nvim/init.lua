require("config.lazy")
require("config.herdr_open")

vim.opt.number = true
vim.opt.autoread = true
vim.api.nvim_create_autocmd({ "FocusGained", "BufEnter", "CursorHold", "CursorHoldI" }, {
	command = "checktime",
})
local _autoread_timer = vim.uv.new_timer()
_autoread_timer:start(1000, 1000, vim.schedule_wrap(function()
	vim.cmd("silent! checktime")
end))
vim.opt.clipboard = "unnamedplus"
vim.opt.tabstop = 4
vim.opt.shiftwidth = 4
vim.opt.expandtab = true
vim.keymap.set("n", "<Esc><Esc>", ":noh<CR>", { silent = true })
vim.keymap.set("n", "<leader>o", function()
	vim.ui.open(vim.fn.expand("%:p"))
end, { desc = "Open file with system default" })
vim.cmd([[cab cc CodeCompanion]])

vim.diagnostic.config({
	signs = {
		text = {
			[vim.diagnostic.severity.ERROR] = " ",
			[vim.diagnostic.severity.WARN] = " ",
			[vim.diagnostic.severity.INFO] = " ",
			[vim.diagnostic.severity.HINT] = " ",
		},
	},
})

-- =====================================================
-- Configure LSP clients
-- =====================================================

-- Set default root markers for all clients
vim.lsp.config("*", {
	root_markers = { ".git" },
})

-- Set configuration for python
vim.lsp.config["pyrightls"] = {
	cmd = { "pyright-langserver", "--stdio" },
	filetypes = { "python" },
	root_markers = {
		"pyproject.toml",
		"setup.py",
		"setup.cfg",
		"requirements.txt",
	},
	settings = {
		python = {
			analysis = {
				autoSearchPaths = true,
				useLibraryCodeForTypes = true,
			},
		},
	},
}

vim.lsp.config["luals"] = {
	-- Command and arguments to start the server.
	cmd = { "lua-language-server" },
	-- Filetypes to automatically attach to.
	filetypes = { "lua" },
	-- Sets the "workspace" to the directory where any of these files is found.
	-- Files that share a root directory will reuse the LSP server connection.
	-- Nested lists indicate equal priority, see |vim.lsp.Config|.
	root_markers = { { ".luarc.json", ".luarc.jsonc" }, ".git" },
	-- Specific settings to send to the server. The schema is server-defined.
	-- Example: https://raw.githubusercontent.com/LuaLS/vscode-lua/master/setting/schema.json
	settings = {
		Lua = {
			runtime = {
				version = "LuaJIT",
			},
			diagnostics = {
				globals = { "vim" },
			},
			workspace = {
				library = vim.api.nvim_get_runtime_file("", true),
				checkThirdParty = false,
			},
		},
	},
}

vim.lsp.config["ruby_lsp"] = {
	cmd = { "ruby-lsp" },
	filetypes = { "ruby", "eruby" },
	root_markers = { "Gemfile", ".git" },
}

-- Enable LSPs
vim.lsp.enable("pyrightls")
vim.lsp.enable("luals")
vim.lsp.enable("ruby_lsp")


-- Activate Treesitter for code files
vim.api.nvim_create_autocmd("FileType", {
	pattern = {
		"c", "cpp", "rust", "go",
		"python", "ruby", "javascript", "typescript", "tsx", "bash",
		"html", "css", "markdown",
		"json", "yaml", "toml", "dockerfile",
		"sql", "lua",
	},
	callback = function()
		pcall(vim.treesitter.start)
	end,
})

-- Weird workaround for markdown highlighting in hover text from the LSP
vim.api.nvim_create_autocmd("BufWinEnter", {
	callback = function(args)
		local buf = args.buf
		-- Check if this is a floating window with nofile buftype (typical for LSP hovers)
		if vim.api.nvim_buf_get_option(buf, "buftype") == "nofile" then
			-- Set filetype to markdown for syntax highlighting
			vim.api.nvim_buf_set_option(buf, "filetype", "markdown")
			-- Start treesitter on this specific buffer
			vim.treesitter.start(buf)
		end
	end,
})
