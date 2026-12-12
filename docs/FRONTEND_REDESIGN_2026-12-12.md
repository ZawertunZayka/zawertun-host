# ZSTI Host — redesign review, 2026-12-12

## Scope and sources

Reviewed the supplied Awesome DESIGN.md collection (Linear/Vercel analyses) and
Ponytail's main, audit and review skills. Immutable source revisions are recorded
in root DESIGN.md. Applied the small-complete-change workflow to the existing
React/Vite/Lucide panel; no framework, service or dependency was added.

This review covers frontend entry points, shared CSS/components, school/local
login, project creation, quota/capacity API shape, browser fixtures, current
architecture/status and relevant backend isolation boundaries. It is not a new
whole-repository security audit or a capacity certification for300sites.

## Findings and changes

1. Hardcoded green primary/navigation styling diverged from theme variables.
   Shared light/dark palette now uses blue actions and independent green success
   states. Existing supporter/seasonal preferences and the Z identity remain.
2. School/local/email-verification screens repeated the identity block. AuthBrand
   centralizes it while keeping existing handlers, labels and verification copy.
3. Public page/hover styling referenced noncanonical theme names. Use the existing
   canvas/hover tokens instead of introducing aliases or another theme system.
4. Overview lacked free-slot visibility even though the capacity API already
   existed. HostingCapacity reuses that API, respects both type and total limits,
   links full types to requests and provides error/retry states. No numbers are
   invented in production. PHP creation link selects PHP; unknown types stay static.
5. The long update feed displaced work tools. Native details keeps updates
   available through keyboard interaction without extra React state/animation.
6. Existing architecture notes in docs/DESIGN.md contained historical machine
   limits. Added an explicit historical notice and canonical design/architecture links.

Safety boundaries unchanged: Microsoft school login remains external; no school
password collection, route authorization, runtime isolation or storage limits were
removed. Shared1200MiB accounting still comes from the server. No database or
filesystem migration is part of this redesign.

## Checks

- Frontend TypeScript passed.
- Production Vite build and Monaco ESM asset verification passed; existing lazy
  Monaco chunk warning remains. No new dependency or warning suppression.
- Chromium:14existing auth/public/support/SFTP smoke checks passed.
- Chromium:4existing project-request/capacity workflows passed.
- New light and dark design scenarios at1440px/390px passed: horizontal fit,
  primary text contrast≥4.5, PHP selection, global-full capacity, request routing,
  retry recovery and keyboard-operated update disclosure.
- Screenshots generated and visually inspected. Fixtures are local test data,
  not real pupil accounts or evidence of actual Entra authentication.

## Remaining gates

Full school/admin credentialed login, real300site/HDD/long-load tests, full-stack
restore and production Rust writer handoff remain separate work. The Rust static
reader remains explicitly incompatible with account mode until binding attestation
is implemented. This redesign does not replace those security/performance gates.

Public health returned Cloudflare530 during this turn before any design deployment.
That observation alone does not establish its cause; deployment is not claimed.

SSH connection to100.82.103.36 timed out before authentication. No design code,
images, network settings or service configuration was deployed to that host in
this turn. Previously authorized deployment can resume when access is restored.

Follow-up review found pre-existing white brand text on light public pages and
ambiguous capacity link names. Scoped header colors and runtime-specific aria
labels fix them; browser checks cover both themes' public header contrast.
Operator confirmed the server is intentionally off and will be powered on later.
No further connection or deployment attempts are made while it remains off.

CI48982219070 for37659a3 completed19/19jobs successfully, including browser
fixtures, production Monaco browser workers, dependency scans and Rust checks.
Follow-up accessibility cases also passed locally in both themes.
