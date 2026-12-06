import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const vite = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');

function check(name: string, assertion: () => void) {
  assertion();
  console.log(`✓ ${name}`);
}

check('app shell has a scoped glass presentation hook', () => {
  assert.match(app, /className="[^"]*billion-glass-shell/);
});

check('desktop sidebar has a scoped glass presentation hook', () => {
  assert.match(app, /billion-glass-sidebar/);
});

check('sticky navigation stack and main viewport expose layout hooks', () => {
  assert.match(app, /billion-glass-stack/);
  assert.match(app, /billion-main-viewport/);
});

check('glass material tokens cover shared surface, border, and elevation', () => {
  assert.match(css, /--billion-glass-surface/);
  assert.match(css, /--billion-glass-border/);
  assert.match(css, /--billion-glass-shadow/);
});

check('glass surfaces include dark and paper theme variants', () => {
  assert.match(css, /\.dark[^\n]*\.billion-glass-sidebar|\.dark \.billion-glass-sidebar/);
  assert.match(css, /\.theme-paper[^\n]*\.billion-glass-sidebar|\.theme-paper \.billion-glass-sidebar/);
});

check('responsive and reduced-motion fallbacks are explicit', () => {
  assert.match(css, /@media[^\{]*max-width:\s*767px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

check('mobile glass blur is capped to reduce GPU compositing cost', () => {
  assert.match(
    css,
    /@media \(max-width: 767px\)[\s\S]*--billion-glass-blur:\s*16px[\s\S]*backdrop-filter:\s*blur\(14px\)/
  );
});

check('Cloudflare preview builds use root paths without changing GitHub Pages base paths', () => {
  assert.match(vite, /base:\s*process\.env\.CF_PAGES === '1' \? '\/' : '\/Billion-app\/'/);
});

console.log('\nAll 8 Billion Glass UI shell tests passed.');
