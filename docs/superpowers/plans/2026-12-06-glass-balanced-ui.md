# Billion Glass UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve Billion's application shell and dashboard surfaces with a restrained Liquid Glass material, balanced information density, responsive behavior, and no business-logic changes.

**Architecture:** Keep the existing React/Tailwind/framer-motion architecture and existing theme modes. Add scoped presentation classes to the app shell, desktop sidebar, sticky navigation stack, and main viewport; define shared glass tokens and responsive/reduced-motion CSS in the existing stylesheet. No new runtime dependency.

**Tech Stack:** React 19, TypeScript, Tailwind CSS 4, Vite, existing CSS design tokens, Node test runner through tsx.

**Spec:** This plan. User-selected direction: glass; density: balanced; priority: appearance and performance.

## Global Constraints
- Do not modify accounting calculations, domain models, IndexedDB, Supabase, authentication, authorization, sync, backup, or worker code.
- Preserve dark, light, and paper themes.
- Preserve RTL, Persian typography, keyboard focus, touch targets, and existing navigation behavior.
- Keep effects scoped to presentation classes; no new dependencies.
- Do not deploy to production or merge into main.

## Review Focus
- Reduced-motion users: glass transitions and decoration must not force motion.
- Narrow screens: no horizontal overflow or obscured content.
- Dark/light/paper themes: surfaces retain readable contrast.
- Existing user appearance preferences: existing theme and glass preferences continue to work.
- Long accounting sessions: avoid excessive blur, animated layers, and heavy shadow painting.

---

### Task 1: Add a visual contract regression test

**Files:**
- Create: `tests/glass-ui-shell.test.ts`
- Modify: `package.json`

- [x] Assert the shell, sidebar, navigation stack, and main viewport expose scoped presentation classes.
- [x] Assert CSS provides light/dark/paper tokens, responsive rules, and reduced-motion handling.
- [x] Run the test before implementation and verify it fails because the new classes/tokens are absent.

### Task 2: Implement the presentation layer

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/index.css`

- [x] Add scoped classes only to the outer shell, sidebar, sticky navigation stack, and main viewport.
- [x] Add shared Liquid Glass tokens and restrained material treatments with opaque fallbacks.
- [x] Preserve light/dark/paper variants, responsive sizing, focus visibility, and reduced-motion behavior.
- [x] Cap mobile glass blur to reduce GPU compositing cost.
- [x] Use the root URL when building under Cloudflare Pages while preserving the GitHub Pages subpath.
- [x] Do not change data flow, callbacks, module routing, or financial calculations.

### Task 3: Verify

- [x] Run `npm run lint`.
- [x] Run `npm run lint:eslint`.
- [x] Run `npm test`.
- [x] Run `npm run build`.
- [x] Review the complete diff and confirm only the planned presentation/test files changed.
- [x] Open a draft PR for CI; do not merge or deploy production.
- [ ] Complete a browser-based responsive visual review using a separate preview host.


## Verification Record

- Final CI run: [47639281742](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47639281742) — success on implementation commit `62237407f92637343c7c0f2e729a1de777555a0a`.
- TypeScript, ESLint, full test suite (including all 8 new glass-shell checks), production build, and delivery manifest/checksum verification passed.
- Dependency audit reported zero vulnerabilities.
- Mobile viewports cap shared glass blur at 16px and dashboard-card blur at 14px/135% saturation to reduce GPU compositing cost.
- The current GitHub Pages workflow deploys only `main`; no separate preview host is configured. The feature branch has not been deployed, and production was not changed. Browser-based visual inspection remains pending a safe preview environment.


## Isolated Preview Environment

- Created Cloudflare Pages project `billion-glass-preview` and connected it to this GitHub repository.
- Preview builds are limited to `design/glass-balanced-ui-2026-12-06`; automatic production deployments are explicitly disabled.
- No environment variables or secrets are configured. The preview uses the app's standalone local mode and does not connect to the production accounting Worker or Supabase data.
- Preview build command: `npm ci && npm run build`; output directory: `dist`.
- The Vite base path uses `/` when `CF_PAGES=1`; GitHub Pages keeps `/Billion-app/`.
- First branch preview deployment succeeded on commit `959b6d5ab68f6e22593bbfe49287027da90b9053` (deployment `764e4335-a5ca-4056-8d11-db6320ca8ee8`). Current branch preview: https://design-glass-balanced-ui-202.billion-glass-preview.pages.dev
