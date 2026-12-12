# ZSTI Host — product design system

Canonical visual reference for the React panel. Implementation: `apps/frontend/src/style.css`.
Preserve the Z mark, ZSTI Host name, Polish interface and working hosting features.

## Sources and interpretation

Reviewed 2026-12-12:

- [Awesome DESIGN.md](https://github.com/voltagent/awesome-design-md), revision
  `f263c872e7ca1d41581cfee762df0017ce9018cc`: Linear and Vercel analyses inform
  surface hierarchy, restrained accents and readable developer interfaces.
- [Ponytail](https://github.com/dietrichgebert/ponytail), revision
  `4b36f09c2754e7663f93afe1ee8b79b684e59356`: reuse existing components, keep changes
  complete and small, retain boundary validation, errors and accessibility.

This is an original product adaptation, not a copied brand template. No custom
brand fonts, third-party logos, tracking, UI framework or skill hooks are installed.
Architecture and safety requirements remain in ARCHITECTURE.md and SECURITY.md.

## Palette

| Token | Light | Dark | Purpose |
|---|---|---|---|
| canvas | #f5f7fb | #0b0d12 | page background |
| surface | #ffffff | #121620 | panels, forms, dialogs |
| subtle | #f8faff | #171c27 | secondary groups and controls |
| text | #1c2433 | #e9edf6 | primary text |
| muted | #536176 | #a2aec2 | descriptions and labels |
| border | #dce2ed | #293143 | thin separation |
| accent | #245bd6 | #8eb2ff | links, icons, focus |
| primary | #285be1 | #396be8 | main actions, white text |
| success | #167347 | #a0e2bd | confirmed running/connected states |
| danger | #b4233b | #ffa1af | failures and destructive actions |

Use shared CSS variables. Do not scatter page-specific hex values. Sidebar and
school identity have a fixed dark treatment with separate readable foregrounds.
Preserve explicit light/dark/system preference and existing supporter/seasonal
accent choices. Blue selection must not imply a healthy service: success is green.

## Layout and typography

System fonts only. Body14px/1.5, supporting text12–13px, panel titles14–17px,
page titles28px. Technical quantities use tabular numbers. Avoid hero-sized
headings in the working dashboard. Corners6–10px; auth card16px. Use hairline
borders instead of heavy shadows. Grid gaps12–24px; keep controls close to data.

Desktop: fixed240px sidebar, bounded content, compact rows and statistics.
Tablet: two-column statistics; existing216px sidebar breakpoint retained.
Phone≤700px: drawer navigation, single-column cards and capacity slots, no
horizontal page scroll. Hide secondary auth feature copy to keep login reachable.
Never force desktop-width tables onto a phone; use their existing scroll regions.

## Shared components and behavior

- AuthBrand is the common school identity for school/local/verification screens.
- Modal, ResourceMeter and formatBytes remain the existing shared primitives.
- HostingCapacity reads the existing capacity API. No hardcoded free-slot counts.
  A global total limit also constrains each displayed type. Full slots link to
  the existing request form; free slots select the corresponding project type.
- Keep missing data as unavailable, not zero. Provide a retry when a read fails.
- Preserve ownership/permissions, shared-account disk semantics, loading/error
  states, confirmation dialogs and Microsoft navigation checks.
- Keep one clear primary action per form. Button labels describe an action;
  anchors navigate. Do not replace working actions with decorative controls.

## Accessibility and performance

Retain labelled inputs, keyboard focus rings, native dialog focus management,
state text alongside color, reduced-motion support and keyboard-operable menus.
No external fonts, bitmap backgrounds, new animation loops or backdrop blur are
needed. Reuse Lucide, React and the current stylesheet. Decorative icons are
hidden from assistive technology where the adjacent text already names them.

## Verification

Run frontend typecheck/build and existing browser suites. Design browser cases
cover both themes at390px and1440px, real API-shaped capacity states, retries,
full-limit request routing and PHP type selection. Browser data is isolated test
fixtures; it does not prove real Entra login or full-stack hosting capacity.
