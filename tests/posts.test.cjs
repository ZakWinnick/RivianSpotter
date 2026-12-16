'use strict';
// Reviews and photos on the web: what each visitor sees and can do, and photo sizing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../js/posts.js');

const post = (over = {}) => ({ id: '11111111-1111-4111-8111-111111111111', placeId: '41', kind: 'review', text: 'Fast chargers.',
  createdAt: Date.UTC(2026, 11, 15, 20), photoUrl: null, author: { id: 'a', name: 'Trail Zak', isPublic: false }, ...over });

test('photos are redrawn no larger than 2048 on the long side and never enlarged', () => {
  assert.deepEqual(P.fitSize(4032, 3024), { width: 2048, height: 1536 });
  assert.deepEqual(P.fitSize(3024, 4032), { width: 1536, height: 2048 });
  assert.deepEqual(P.fitSize(800, 600), { width: 800, height: 600 });
});

test('a post shows its author, date and text, escaped', () => {
  const html = P.postHtml(post({ text: '<script>alert(1)</script>', author: { id: 'a', name: 'A & B' } }), {});
  assert.match(html, /A &amp; B/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Dec 15, 2026/);
});

test('signed out sees no actions; others can report; authors can delete', () => {
  assert.doesNotMatch(P.postHtml(post(), {}), /data-posts-(flag|delete)/);
  assert.match(P.postHtml(post(), { me: 'b' }), /data-posts-flag=/);
  assert.doesNotMatch(P.postHtml(post(), { me: 'b' }), /data-posts-delete/);
  assert.match(P.postHtml(post(), { me: 'a' }), /data-posts-delete=/);
  const reporting = P.postHtml(post(), { me: 'b', reporting: post().id });
  for (const [value, label] of P.REASONS) assert.match(reporting, new RegExp(`value="${value}">${label}<`));
  assert.match(reporting, />Send Report</);
});

test('a photo post shows its image with a useful description', () => {
  assert.match(P.postHtml(post({ kind: 'photo', text: '', photoUrl: 'https://x.test/p.jpg?sig' }), {}), /<img class="post-photo" src="https:\/\/x\.test\/p\.jpg\?sig" alt="Photo of this place"/);
  assert.match(P.postHtml(post({ kind: 'photo', text: 'Lounge', photoUrl: 'https://x.test/p.jpg' }), {}), /alt="Photo: Lounge"/);
});

test('the composer follows the account: hidden where accounts aren’t offered, a sign-in link, or the form', () => {
  assert.equal(P.composerHtml('41', { available: false, signedIn: true }), '');
  assert.match(P.composerHtml('41', { available: true, signedIn: false }), /href="\/saved\.html">Sign in with Apple/);
  const form = P.composerHtml('41', { available: true, signedIn: true, draft: 'Kept <draft>' });
  assert.match(form, /Kept &lt;draft&gt;<\/textarea>/);
  assert.match(form, />Post Review</);
  assert.match(form, /accept="image\/\*"/);
  const withPhoto = P.composerHtml('41', { available: true, signedIn: true, photo: { url: 'blob:x' } });
  // The caption has its own form, so Enter there posts the photo, never the review.
  assert.match(withPhoto, /<\/form><form class="post-preview" data-posts-photo-form>.*name="caption".*type="submit" data-posts-send-photo>Post Photo<.*<\/form>/);
  // The file input stays in the keyboard order (visually hidden, not the hidden attribute).
  assert.match(form, /<input class="sr-only" type="file" accept="image\/\*" data-posts-photo>/);
  assert.doesNotMatch(form, /data-posts-photo hidden/);
  assert.match(P.composerHtml('41', { available: true, signedIn: true, busy: true }), /Posting…|disabled/);
});

test('a place section shows loading, empty, failed and listed states', () => {
  assert.match(P.sectionHtml('41', {}), /Loading reviews and photos/);
  assert.match(P.sectionHtml('41', { posts: [] }), /No reviews or photos yet/);
  assert.match(P.sectionHtml('41', { failed: true }), /couldn’t load/);
  assert.match(P.sectionHtml('41', { posts: [post()] }), /class="post-list"/);
  assert.match(P.sectionHtml('41', {}), /<h2>.*Reviews &amp; Photos<\/h2>/);
});

test('the moderation queue lists reasons and offers Keep and Remove', () => {
  const html = P.queueHtml([post({ status: 'hidden', reports: 3, reasons: ['spam', 'spam', 'personal-info'] })]);
  assert.match(html, /Hidden · 3 reports · Spam, Personal Info/);
  assert.match(html, /data-queue="keep"/);
  assert.match(html, /data-queue="remove"/);
  assert.match(P.queueHtml([]), /Nothing to review/);
});

test('every page with a place loads the posts module, which the build and offline cache ship', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const page of ['index.html', 'dynamic.html', 'saved.html']) assert.match(read(page), /<script defer src="\/js\/posts\.js"><\/script>/);
  assert.match(read('js/app.js'), /data-posts="\$\{p\.id\}"/);
  assert.match(read('js/dynamic-views.js'), /data-posts="\$\{p\.id\}"/);
  assert.match(read('service-worker.js'), /'\/js\/posts\.js'/);
  assert.match(read('build.js'), /'js\/posts\.js'/);
});
