# Log
- 2026-12-14: Confirmed `herdr-app status` lists each parker-toast as an overlay, which makes tools/browser/app/main.js:398 mark the browser covered.
- 2026-12-14: Herdr stacks toasts bottom-right over the right-hand pane, where Cmd+Shift+B docks the browser. A toast mod can't choose its position.
- 2026-12-14: A self-closing notification mod (demo-quiet) showed in 1 of 40,315 back-to-back status polls. At the browser's 100 ms poll the blink risk is tiny, and adding the toast mod's name to the cover check's ignore list removes it.
- 2026-12-14: Prototyped in a smoke window (r40778): toast-relay (root "toast", writes shared toastdock.items, closes at once) + toast-dock (floating block on `sidebar`, edge bottom). Status listed it under floats with overlays [] while three toasts showed. Confirmed the option works.
- 2026-12-14: Prototyped a tab-bar pill (float on `tabs`, edge top). It fits the 42 px bar and spills a few px onto the day strip, never onto panes.
- 2026-12-14: Chose seven options instead of 5-6. Swapped "let the page win" (in the cause text now) for "the browser draws it" after review.
- 2026-12-14: Review round 1 (15 findings): fixed macOS click claim (terminal-notifier -execute), timeouts in the dock plan, one layout file, the drag risk, phone nav, the pill crop and the voice. Rejected "glances lives in dotfiles" because it's in the kit.
- 2026-12-14: Review round 2 (7 findings): attach the dock to sidebar-lists so it clears the footer, toasts with no timeout persist, browser-draws-it covers the page, and layout fixes. All applied.
- 2026-12-14: Verified at 1360 px, 390 px (no overflow except the scrolling JSON block) and in the light theme.
