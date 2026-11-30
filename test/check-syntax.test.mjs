import test from 'node:test';
import assert from 'node:assert/strict';
import { checkHtml } from '../scripts/check-syntax.mjs';

test('the app syntax check compiles inline classic scripts without running them', () => {
  assert.doesNotThrow(() => checkHtml('<script>throw Error("must not run");</script>', 'example.html'));
  assert.throws(() => checkHtml('<html>\n<head>\n<script>\nconst = 1;\n</script>', 'example.html'),
    (error) => error instanceof SyntaxError && error.stack.includes('example.html:4'));
});

test('an unclosed script tag is reported rather than silently skipped', () => {
  assert.throws(() => checkHtml('<head>\n<script>\nconst ok = true;', 'example.html'), /example\.html:2: missing <\/script>/);
});

test('invalid JSON-LD is reported as JSON with its HTML location', () => {
  assert.doesNotThrow(() => checkHtml('<script type="application/ld+json">{"name":"Store"}</script>', 'example.html'));
  assert.throws(() => checkHtml('\n<script type="application/ld+json">{"name":}</script>', 'example.html'), /example\.html:2 \(JSON script\)/);
});
