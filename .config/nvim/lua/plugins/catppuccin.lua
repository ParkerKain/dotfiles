return {
	"catppuccin/nvim",
	name = "catppuccin",
	lazy = false,
	priority = 1000,
	config = function()
		require("catppuccin").setup({
			flavour = "macchiato",
			-- Theme every installed plugin that Catppuccin supports.
			auto_integrations = true,
		})
		vim.cmd.colorscheme("catppuccin-macchiato")
	end,
}
