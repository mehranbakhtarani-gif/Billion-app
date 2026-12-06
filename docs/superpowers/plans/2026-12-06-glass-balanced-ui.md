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

- [ ] Assert the shell, sidebar, navigation stack, and main viewport expose scoped presentation classes.
- [ ] Assert CSS provides light/dark/paper tokens, responsive rules, and reduced-motion handling.
- [ ] Run the test before implementation and verify it fails because the new classes/tokens are absent.

### Task 2: Implement the presentation layer

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/index.css`

- [ ] Add scoped classes only to the outer shell, sidebar, sticky navigation stack, and main viewport.
- [ ] Add shared Liquid Glass tokens and restrained material treatments with opaque fallbacks.
- [ ] Preserve light/dark/paper variants, responsive sizing, focus visibility, and reduced-motion behavior.
- [ ] Do not change data flow, callbacks, module routing, or financial calculations.

### Task 3: Verify

- [ ] Run `npm run lint`.
- [ ] Run `npm run lint:eslint`.
- [ ] Run `npm test`.
- [ ] Run `npm run build`.
- [ ] Review the complete diff and confirm only the planned presentation/test files changed.
- [ ] Open a draft PR for CI and preview review; do not merge or deploy production.
