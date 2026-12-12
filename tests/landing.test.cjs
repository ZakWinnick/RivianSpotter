'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../landing/index.html'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../landing/landing.css'), 'utf8');

test('the landing page follows the copy rules', () => {
  for (const text of [html, css]) {
    assert.doesNotMatch(text, /—|&mdash;/, 'no em dashes');
    assert.doesNotMatch(text, /roamer/i);
  }
  assert.match(html, /isn&rsquo;t affiliated with or endorsed by Rivian|Not affiliated with or endorsed by Rivian/);
});

test('the landing page points to the explorer, the App Store and its own assets', () => {
  assert.match(html, /<link rel="canonical" href="https:\/\/rivspotter\.com\/">/);
  assert.match(html, /<meta name="apple-itunes-app" content="app-id=6825136178">/);
  assert.match(html, /<html[^>]+data-app-store="pending"/);
  assert.match(html, /href="https:\/\/apps\.apple\.com\/app\/id6825136178"/);
  assert.match(html, /href="https:\/\/app\.rivspotter\.com\/"/);
  for (const [tag] of html.matchAll(/<a [^>]*href="https:\/\/app\.rivspotter\.com\/"[^>]*>/g)) assert.match(tag, /target="_blank" rel="noopener"/, 'web app links open in a new tab');
  for (const [, url] of html.matchAll(/(?:src|href|srcset)="(\/[^"\s,]+)/g)) {
    assert.ok(url.startsWith('/landing/'), url);
    assert.ok(fs.existsSync(path.join(__dirname, '..', url)), url);
  }
});
