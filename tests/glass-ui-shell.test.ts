import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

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
  const mobileRules = css.match(/@media \(max-width: 767px\)[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(mobileRules, /--billion-glass-blur:\s*16px/);
  assert.match(mobileRules, /backdrop-filter:\s*blur\(14px\)/);
});

console.log('\nAll 7 Billion Glass UI shell tests passed.');
