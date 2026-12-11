# Billion UI Redesign Plan

Target repository: `mehranbakhtarani-gif/Billion-app`  
Target branch: `main`  
Scope: visual and interaction-layer redesign only. Accounting, inventory, persistence, synchronization, and business rules must remain intact.

## Acceptance criteria

- The dashboard composition, cards, navigation, workspace tabs, glass surfaces, map treatment, typography, spacing, and motion are compared against the supplied video reference.
- RTL Persian content remains readable at phone, tablet, and desktop breakpoints.
- Fixed navigation never obscures the final row, control, or action in a scrollable workspace.
- Navigation and dashboard shortcuts lead to the intended modules.
- Accounting and inventory workflows retain their existing behavior.
- Production build, type checks, lint, unit tests, and browser smoke tests pass before a visual pass is considered complete.

## Work phases

- [x] Establish a stable baseline on `main` and preserve existing business logic.
- [x] Fix the mobile bottom-dock scroll clearance (commit `2d7eeb2`).
- [x] Confirm CI and GitHub Pages deployment for `2d7eeb2`.
- [x] Complete Chromium smoke tests and inspect the resulting screenshots.
- [ ] Audit dashboard, shared shell, workspace tabs, and all workspace screens.
- [ ] Consolidate the video-reference CSS cascade; remove obsolete/contradictory overrides only after confirming their rendered effect.
- [ ] Rebuild and visually validate the dashboard composition as a coherent layout rather than a sequence of isolated patches (responsive flow correction committed; visual QA pending).
- [ ] Normalize shared card, panel, tab, and navigation primitives across workspaces (dashboard KPI cards, chart panels and compact mobile tabs refined in pass 25; shared workspaces still pending).
- [ ] Audit interactive controls and verify their destinations/actions.
- [ ] Run responsive visual QA and regression tests on phone, tablet, and desktop (new pass 24 is awaiting CI/browser results).
- [ ] Compare against the original video frame-by-frame and tune remaining differences.
- [ ] Publish the verified result and record the final commit and deployment URL.

## Initial audit findings

- `src/styles/billion-video-ui.css` is approximately 3,100 lines.
- Dashboard and mobile selectors are redefined in multiple later media-query blocks. This creates a fragile cascade and makes local fixes easy to override accidentally.
- `DashboardView.tsx` contains a distinct executive dashboard composition with map shortcuts and financial summary cards; those controls have explicit navigation handlers.
- The global workspace-tab strip and dashboard's own tabs are separate UI systems and must be treated separately during the redesign.
- The browser smoke run for `2d7eeb2` completed successfully; later pass 23 introduced the intended mobile vertical flow, but pass 24 now also restores normal-flow grid behavior on desktop and tablet.

## Reference dependency

The original reference video is not present in the current working context. Exact frame-by-frame matching cannot be certified until the video (or representative frames) is available again. Work that can be validated from the repository and browser screenshots continues independently.


## Batch implementation — 2026-12-11

- Audited the final dashboard JSX hierarchy: the map panel and analytics strip are siblings inside `.billion-reference-main`, with the financial summary as a separate side column.
- Found a cascade conflict: an earlier desktop pass changed `.billion-reference-main` to `display:block` and absolutely positioned the analytics strip, while the later reference pass declared grid rows without restoring grid display. The CSS therefore did not implement its own stated reading order on desktop.
- Committed pass 24 (`577fee2`): restored explicit grid flow for desktop, tablet, and mobile; map and analytics now occupy separate rows instead of overlapping; tablet uses a single-column dashboard flow; added consistent keyboard focus-visible treatment for dashboard controls and reinforced reduced-motion behavior.
- This is a layout/interaction-layer change only. Dashboard JSX, accounting calculations, inventory values, navigation handlers, and persistence were not modified.
- Pass 24 is not visually accepted yet. CI, production build, deployment, and browser screenshots must complete before this phase is marked done.
- The supplied reference video is available in the active conversation upload; use it as the visual source for the next screenshot comparison.


## Batch implementation — passes 24–25

- Pass 24 (577fee2) passed CI, browser/responsive QA, and PWA deployment on the following documentation commit (d3bf5a8); browser artifacts were downloaded and inspected at desktop and mobile sizes.
- Desktop screenshot confirms the map remains the dominant visual surface, the KPI summary is a right-side glass panel, and the mix/sales panels sit below the map without the prior overlapping layout.
- Mobile screenshot revealed the dashboard tab panel consumed excessive vertical space before the map. Pass 25 (54db22f) changes dashboard tabs to a compact horizontally scrollable pill rail on phones, retaining the vertical floating rail on desktop.
- Pass 25 also refines KPI card hierarchy, glass panel depth, chart grid/bar treatment, activity-row hover feedback, and map shortcut pills. Reduced-motion behavior is preserved.
- Pass 25 changes presentation only; no dashboard calculations, navigation destinations, accounting or inventory data paths were modified.
- Pass 25 still requires CI, deployment, and fresh screenshot inspection before acceptance.
