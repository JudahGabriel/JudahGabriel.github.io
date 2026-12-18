import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalizeFacebookItems, fetchFacebookActivity } from "./facebook-activity.mjs";

const post = {
  url: "https://www.facebook.com/judahgabriel/posts/pfbidExample123",
  created_at: "2026-12-17T21:24:00-08:00",
  title: "First paragraph.\n\nSecond paragraph with <text> & Hebrew: שלום",
  media: [{
    url: "/assets/facebook/pfbidExample123-1.png",
    width: 800, height: 1200, alt_text: "An attached image",
  }],
};

test("Facebook captures become stable deduplicated cards with full text and original dates", () => {
  const items = normalizeFacebookItems([
    post,
    { ...post, url: `${post.url}?tracking=1#fragment` },
    { ...post, url: "https://www.facebook.com/judahgabriel/posts/12345", created_at: "2026-12-18T10:00:00Z" },
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "facebook-12345");
  assert.equal(items[1].id, "facebook-pfbidExample123");
  assert.equal(items[1].url, "https://www.facebook.com/judahgabriel/posts/pfbidExample123");
  assert.equal(items[1].created_at, "2026-12-18T05:24:00.000Z");
  assert.equal(items[1].source, "facebook");
  assert.equal(items[1].title, post.title);
  assert.deepEqual(items[1].media, post.media);
});

test("Facebook history keeps the newest 30 distinct posts", () => {
  const items = normalizeFacebookItems(Array.from({ length: 32 }, (_, i) => ({
    ...post,
    url: `https://www.facebook.com/judahgabriel/posts/${i + 1}`,
    created_at: new Date(Date.UTC(2026, 10, i + 1)).toISOString(),
  })));
  assert.equal(items.length, 30);
  assert.equal(items[0].id, "facebook-32");
  assert.equal(items.at(-1).id, "facebook-3");
});

test("foreign profiles and non-post URLs reject the whole Facebook capture", () => {
  for (const url of [
    "https://example.com/judahgabriel/posts/123",
    "https://www.facebook.com/someoneelse/posts/123",
    "https://www.facebook.com/judahgabriel",
    "http://www.facebook.com/judahgabriel/posts/123",
    "https://user@www.facebook.com/judahgabriel/posts/123",
    "https://www.facebook.com:444/judahgabriel/posts/123",
  ]) {
    assert.throws(() => normalizeFacebookItems([post, { ...post, url }]), /Facebook/);
  }
});

test("incomplete text, dates, and malformed captures are rejected rather than published", () => {
  for (const invalid of [
    { ...post, created_at: "not a date" },
    { ...post, created_at: "2026-12-17" },
    { ...post, created_at: "2026-02-30T12:00:00Z" },
    { ...post, created_at: "2026-12-17T24:00:00Z" },
    { ...post, title: null, media: [] },
    { ...post, title: { text: "not a string" } },
    { ...post, media: "not an array" },
    null,
  ]) {
    assert.throws(() => normalizeFacebookItems([invalid]), /Facebook/);
  }
  assert.throws(() => normalizeFacebookItems({ items: [] }), /Facebook/);
});

test("image-only posts keep all images and reject expiring URLs or unsafe local paths", () => {
  const images = Array.from({ length: 5 }, (_, i) => ({
    ...post.media[0], url: `/assets/facebook/post-${i + 1}.png`,
  }));
  const [item] = normalizeFacebookItems([{ ...post, title: null, media: images }]);
  assert.equal(item.title, null);
  assert.equal(item.media.length, 5);
  for (const invalid of [
    { ...images[0], url: "https://scontent.example.com/image.jpg" },
    { ...images[0], url: "/assets/facebook/../private.png" },
    { ...images[0], url: "/assets/facebook/%2e%2e.png" },
    { ...images[0], width: 0 },
    { ...images[0], height: "1200" },
  ]) {
    assert.throws(() => normalizeFacebookItems([{ ...post, media: [invalid] }]), /Facebook/);
  }
});

test("Facebook loader surfaces missing or corrupt source files and normalizes verified captures", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "facebook-test-"));
  const file = path.join(root, "facebook.json");
  try {
    await assert.rejects(fetchFacebookActivity(file), { code: "ENOENT" });
    await writeFile(file, "{broken");
    await assert.rejects(fetchFacebookActivity(file));
    await writeFile(file, JSON.stringify({ items: [post] }));
    const items = await fetchFacebookActivity(file);
    assert.equal(items[0].id, "facebook-pfbidExample123");
    assert.equal(items[0].media[0].url, "/assets/facebook/pfbidExample123-1.png");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
