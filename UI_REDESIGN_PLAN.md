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
- [ ] Rebuild the dashboard composition as a coherent layout rather than a sequence of isolated patches.
- [ ] Normalize shared card, panel, tab, and navigation primitives across workspaces.
- [ ] Audit interactive controls and verify their destinations/actions.
- [ ] Run responsive visual QA and regression tests on phone, tablet, and desktop.
- [ ] Compare against the original video frame-by-frame and tune remaining differences.
- [ ] Publish the verified result and record the final commit and deployment URL.

## Initial audit findings

- `src/styles/billion-video-ui.css` is approximately 3,100 lines.
- Dashboard and mobile selectors are redefined in multiple later media-query blocks. This creates a fragile cascade and makes local fixes easy to override accidentally.
- `DashboardView.tsx` contains a distinct executive dashboard composition with map shortcuts and financial summary cards; those controls have explicit navigation handlers.
- The global workspace-tab strip and dashboard's own tabs are separate UI systems and must be treated separately during the redesign.
- The last available browser run for commit `2d7eeb2` is still running; its screenshots must be inspected before marking the mobile clearance fix visually verified.

## Reference dependency

The original reference video is not present in the current working context. Exact frame-by-frame matching cannot be certified until the video (or representative frames) is available again. Work that can be validated from the repository and browser screenshots continues independently.
