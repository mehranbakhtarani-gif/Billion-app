# Glisse preview

This branch is an isolated visual experiment based on `main`.

- Upstream skill: `0kzh/glisse`
- Pinned version: `1.0.2`
- Skill location: `.agents/skills/glisse/`
- Preview PWA path: `/Billion-app/preview/`
- Production source: `main` (built separately into the Pages artifact)

The preview workflow assembles the current `main` build at the site root and this branch's build under `/preview/`. It does not merge or modify `main`. Preview localStorage, sessionStorage, IndexedDB databases and runtime cache names are namespaced so they do not reuse production browser data.

The integration applies Glisse's `Glass` material to the existing sticky utility stack and maps Glisse theme tokens to Billion's existing light, dark and paper themes. Existing accounting views, data flows, forms, print styles and navigation logic remain unchanged.

This is a visual preview only. Browser-side storage is namespaced, but any configured remote backend credentials or endpoints may still point to the same services as production. Do not create real transactions or enter sensitive production data until backend isolation has been verified.
