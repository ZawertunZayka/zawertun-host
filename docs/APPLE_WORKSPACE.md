# Apple-inspired workspace

The shell follows the user's visual references: a narrow graphite shortcut rail,
a separate rounded navigation pane, rounded content surfaces and quiet borders.
The sidebar profile precedes navigation. All shortcuts call the existing router;
there are no decorative buttons, fabricated metrics or new API contracts.

`src/WorkspaceRail.tsx` contains only navigation. `src/apple-shell.css` is the
explicit visual layer after the existing functional stylesheet. System theme
and saved theme preference remain unchanged. At widths below 1100 px the rail
hides; below 701 px the full existing mobile drawer is used. Cards are opaque;
only the desktop sidebar uses a bounded blur. Reduced transparency disables it,
and forced-colors preserves rail focus/navigation. No animation library added.

## Typography

Doto is the bundled open dot-matrix display font, including Polish diacritics.
It is an alternative to Nothing Ndot, not the original proprietary font. Two
local WOFF2 subsets total about 9 KiB. Sources, checksums and OFL are under
`apps/frontend/public/fonts/`. A licensed local NDot 55 installation may be used
first; system sans-serif fonts remain on controls, body copy and dense labels.
No font request is sent to Google or Nothing while using the panel.

## Validation and rollback

Local Chromium fixtures cover login, account linking, emergency TOTP UI, public
pages, requests/admin review, capacity errors, keyboard rail/drawer navigation,
contrast, Polish font loading and no horizontal overflow in both themes. Test
output: tests/browser/test-results/design (ignored generated screenshots).
This does not prove a real Entra login or production API/backend behavior.

Before edits, source backup: pre-apple-ui-9510066.tar.gz in the private local
backup directory. These changes do not migrate data or change backend/auth.
To revert the shell through a normal reviewed commit, restore the previous
main.tsx, remove the new rail/CSS imports, then rebuild the frontend. Existing
styles remain available; no Git history rewrite is needed. Production was not
changed while the server is switched off.
