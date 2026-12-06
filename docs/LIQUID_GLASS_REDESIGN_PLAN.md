# Billion Liquid Glass Redesign — Implementation Plan

## Approved direction

- Visual language: Glisse Liquid Glass, balanced intensity (option B).
- Palette: navy and turquoise.
- Navigation: desktop sidebar plus mobile bottom navigation and a secondary More menu.
- Motion: expressive transitions and interaction feedback, with reduced-motion support.
- Themes: light, dark, and Paper.
- Scope: full UI redesign, delivered incrementally.

## Non-negotiable invariants

1. Do not change accounting calculations, persistence schemas, sync protocols, backup/restore behavior, authentication, or audit semantics as part of visual work.
2. Keep RTL and Persian typography correct.
3. Keep transaction tables, ledger rows, monetary values, and data-entry forms opaque/high-contrast. Glass is reserved for navigation, floating controls, overlays, and selected summary surfaces.
4. Every glass surface must have a graceful opaque fallback. Mark the content behind refraction with `data-glisse-backdrop`; keep marked backdrops decorative and same-origin/CORS-safe.
5. Respect reduced motion, reduced transparency, and increased contrast.
6. Keep the existing light/dark/Paper theme model; map Glisse's theme and `--lg-*` tokens to the app theme without replacing the app's theme persistence.

## Delivery sequence

1. **Foundation and compatibility:** inspect current React/Vite/theme architecture, add isolated design tokens and fallback CSS, and verify dependency-lock strategy.
2. **Dashboard proof of concept:** convert a small, reversible set of dashboard summary surfaces and a navigation prototype; preserve the existing data and handlers.
3. **Cross-browser validation:** Chrome/Edge, Firefox, Safari/iOS, and Chrome/Android. Verify fallback rendering, keyboard focus, touch targets, RTL, scroll behavior, and reduced motion.
4. **Page-by-page conversion:** navigation and overlays first, then dashboard, then operational views. Keep dense tables and financial forms on the existing accessible controls unless a Glisse component is a clear fit.
5. **Regression and release:** run typecheck, lint, test suite, build, PWA/offline checks, and compare screenshots before proposing merge.

## Current repository observations

- The project uses React 19, Vite 8, Tailwind CSS 4, Framer Motion, and a substantial existing theme system.
- The current app already has light, dark, and Paper theme tokens and reduced-motion handling.
- The package lock is committed and CI uses `npm ci`; adding Glisse must update `package-lock.json` in the same change. Do not edit only `package.json`.
- Glisse documents React 18+ support. It provides glass controls, but does not provide a table, textarea, tooltip, popover, accordion, or date picker. Keep existing controls for those cases.
- Glisse's cross-browser refraction requires the backdrop to be marked with `data-glisse-backdrop`. Without a marked backdrop, other browsers retain frost/rim treatment but do not bend the live page.

## Current implementation

- Added `glisse` 1.0.2 as a direct dependency and recorded it in the v3 lockfile.
- Added the isolated Liquid Glass token/fallback layer in `src/styles/liquid-glass-foundation.css`.
- Synced Glisse's `data-theme` attribute with Billion's existing light/dark theme state; Paper intentionally maps to Glisse's light material while retaining Billion's Paper palette tokens.
- Added the first Glisse `Glass` surface to the dashboard's company/fiscal-year/balance-status metadata. The dashboard backdrop is marked with `data-glisse-backdrop` so Safari and Firefox can refract the marked content too.
- Kept the financial data tables and editable form controls untouched.

## Validation status

The foundation, navigation, dashboard header, KPI Bento cards, account watchlist, analytics panels, pending approvals, intelligence panels, invoices, inventory, reports, vouchers, offline sync dashboard, and shared app shell now use the approved navy/turquoise direction. Only presentation utility classes and chart accents were changed; accounting handlers and calculations were not intentionally altered. CI run 47669052574 passed dependency installation/audit, TypeScript, ESLint, tests, production build, and delivery-manifest verification for commit ec5f4f1; the workflow-generated manifest-only commit followed. The subsequent broader palette sweep is awaiting its own CI result. Browser QA has not yet been performed; Chrome/Edge, Firefox, Safari/iOS, and Android Chrome remain required before merge.
