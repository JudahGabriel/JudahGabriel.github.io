import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { crosspostActivity as publishActivity } from "./publish-kineti.mjs";

const crosspostActivity = (options) => publishActivity({
  headlineGenerator: async () => "A Short Generated Blog Post Title",
  ...options,
});

const env = {
  BLOGGER_CLIENT_ID: "test-client",
  BLOGGER_CLIENT_SECRET: "test-secret",
  BLOGGER_REFRESH_TOKEN: "test-refresh",
};
const item = (overrides = {}) => ({
  id: "x-123", source: "x", title: "A new thought #kineti",
  created_at: "2026-12-18T00:00:00.001Z",
  url: "https://x.com/judahgabriel/status/123", media: [],
  ...overrides,
});
const emptyState = () => ({ version: 1, entries: {} });

function blogger({ existing = [], insert, list, listStatus = 200, tokenStatus = 200, blogUrl } = {}) {
  const posts = [];
  const calls = [];
  return {
    posts, calls,
    request: async (input, options = {}) => {
      const url = new URL(input);
      calls.push({ url, options });
      if (url.href === "https://oauth2.googleapis.com/token") {
        assert.equal(options.method, "POST");
        assert.equal(new URLSearchParams(options.body).get("grant_type"), "refresh_token");
        return Response.json({ access_token: "test-access" }, { status: tokenStatus });
      }
      assert.equal(options.headers.Authorization, "Bearer test-access");
      assert.equal(options.redirect, "error");
      if (url.pathname.endsWith("/blogs/byurl")) {
        assert.equal(url.searchParams.get("url"), "https://blog.judahgabriel.com/");
        return Response.json({ id: "456", url: blogUrl ?? "http://blog.judahgabriel.com/" });
      }
      assert.equal(url.origin + url.pathname, "https://www.googleapis.com/blogger/v3/blogs/456/posts");
      if (options.method === "POST") {
        assert.equal(url.searchParams.get("isDraft"), "false");
        const post = JSON.parse(options.body);
        posts.push(post);
        return insert ? insert(post) : Response.json({
          id: String(100 + posts.length), url: `https://blog.judahgabriel.com/2026/12/post-${posts.length}.html`,
        });
      }
      assert.equal(url.searchParams.get("labels"), "kineti-crosspost");
      assert.equal(url.searchParams.get("fetchBodies"), "true");
      return list ? list(url) : Response.json({ items: existing }, { status: listStatus });
    },
  };
}

test("only X/Facebook title matches strictly after the exact baseline are published, oldest first", async () => {
  const api = blogger();
  const state = emptyState();
  await crosspostActivity({
    items: [
      item({ id: "x-before", created_at: "2026-12-17T23:59:59.999Z" }),
      item({ id: "x-boundary", created_at: "2026-12-18T00:00:00.000Z" }),
      item({ id: "x-no-marker", title: "No marker" }),
      item({ id: "github-1", source: "github" }),
      item({ id: "x-later", url: "https://x.com/judahgabriel/status/789", created_at: "2026-12-19T00:00:00Z" }),
      item({ id: "facebook-pfbid123", source: "facebook", title: "First #KiNeTi",
        url: "https://www.facebook.com/judahgabriel/posts/pfbid123" }),
    ],
    state, env, request: api.request, saveState: async () => {},
  });
  assert.equal(api.posts.length, 2);
  assert.equal(api.posts[0].title, "A Short Generated Blog Post Title");
  assert.ok(api.posts[0].content.includes("First"));
  assert.ok(api.posts[1].content.includes("A new thought"));
  assert.deepEqual(Object.keys(state.entries).sort(), ["facebook-pfbid123", "x-later"]);
  assert.ok(Object.values(state.entries).every((entry) => entry.status === "published"));
});

test("publication preserves escaped text, links, all images, and linked video previews", async () => {
  const api = blogger();
  await crosspostActivity({
    items: [item({
      title: 'A <script>alert("x")</script> & thought #kineti\n\nSee https://example.com/?a=1&b=2',
      media: [
        { url: "https://pbs.twimg.com/media/photo.jpg", width: 100, height: 200, alt_text: 'A "photo"' },
        { url: "https://pbs.twimg.com/media/video.jpg", width: 100, height: 200, video: true, type: "video" },
      ],
    }), item({
      id: "facebook-pfbid123", source: "facebook", title: "Facebook #kineti",
      url: "https://www.facebook.com/judahgabriel/posts/pfbid123",
      media: [{ url: "/assets/facebook/saved.jpg", width: 300, height: 200, alt_text: "Saved image" }],
    })],
    state: emptyState(), env, request: api.request, saveState: async () => {},
  });
  const html = api.posts[0].content;
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; thought'));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.toLowerCase().includes("#kineti"));
  assert.ok(html.includes('<a href="https://example.com/?a=1&amp;b=2">'));
  assert.ok(html.includes('alt="A &quot;photo&quot;"'));
  assert.ok(html.includes('<a href="https://x.com/judahgabriel/status/123"><img'));
  assert.ok(html.includes("Watch video on X"));
  assert.ok(html.includes('datetime="2026-12-18T00:00:00.001Z"'));
  assert.ok(api.posts[1].content.includes('src="https://judahgabriel.github.io/assets/facebook/saved.jpg"'));
});

test("published entries are not repeated and Blogger source references recover missing local state", async () => {
  const api = blogger({
    existing: [{
      id: "900", url: "https://blog.judahgabriel.com/2026/12/existing.html",
      content: '<p>Originally posted on <a href="https://x.com/judahgabriel/status/123">X</a> on <time datetime="2026-12-18T00:00:00.001Z">2026-12-18T00:00:00.001Z</time>.</p>',
    }],
  });
  const state = emptyState();
  await crosspostActivity({ items: [item()], state, env, request: api.request, saveState: async () => {} });
  assert.equal(api.posts.length, 0);
  assert.equal(state.entries["x-123"].post_id, "900");
  const calls = api.calls.length;
  await crosspostActivity({ items: [item()], state, env, request: api.request, saveState: async () => {} });
  assert.equal(api.calls.length, calls);
});

test("queued entries survive missing credentials and leaving the rolling activity feed", async () => {
  const state = emptyState();
  const snapshots = [];
  await assert.rejects(crosspostActivity({
    items: [item()], state, env: {}, saveState: async () => snapshots.push(structuredClone(state)),
    request: async () => assert.fail("Unconfigured publisher must not access the network"),
  }), /BLOGGER_CLIENT_ID/);
  assert.equal(snapshots.at(-1).entries["x-123"].status, "queued");
  const api = blogger();
  await crosspostActivity({ items: [], state, env, request: api.request, saveState: async () => {} });
  assert.equal(api.posts.length, 1);
  assert.equal(state.entries["x-123"].status, "published");
});

test("an uncertain insert stays pending and cannot be automatically inserted again", async () => {
  const state = emptyState();
  const api = blogger({ insert: () => { throw new Error("Timeout with test-secret"); } });
  const snapshots = [];
  await assert.rejects(crosspostActivity({
    items: [item()], state, env, request: api.request,
    saveState: async () => snapshots.push(structuredClone(state)),
  }), /uncertain|pending/i);
  assert.equal(snapshots.at(-1).entries["x-123"].status, "pending");
  assert.equal(api.posts.length, 1);
  const retry = blogger();
  await assert.rejects(crosspostActivity({
    items: [item()], state, env, request: retry.request, saveState: async () => {},
  }), /manual|verify/i);
  assert.equal(retry.posts.length, 0);
  const recovered = blogger({
    existing: [{ id: "900", url: "https://blog.judahgabriel.com/2026/12/recovered.html",
      content: '<p>Originally posted on <a href="https://x.com/judahgabriel/status/123">X</a> on <time datetime="2026-12-18T00:00:00.001Z">2026-12-18T00:00:00.001Z</time>.</p>' }],
  });
  await crosspostActivity({ items: [], state, env, request: recovered.request, saveState: async () => {} });
  assert.equal(state.entries["x-123"].status, "published");
});

test("confirmed API rejection stays queued and prior successes remain recorded", async () => {
  const state = emptyState();
  let count = 0;
  const api = blogger({ insert: () => ++count === 1
    ? Response.json({ id: "900", url: "https://blog.judahgabriel.com/2026/12/first.html" })
    : Response.json({ error: "test-secret" }, { status: 429 }),
  });
  await assert.rejects(crosspostActivity({
    items: [item(), item({ id: "x-124", url: "https://x.com/judahgabriel/status/124",
      created_at: "2026-12-19T00:00:00Z" })],
    state, env, request: api.request, saveState: async () => {},
  }), /HTTP 429/);
  assert.equal(state.entries["x-123"].status, "published");
  assert.equal(state.entries["x-124"].status, "queued");
});

test("a failed state checkpoint prevents the insert", async () => {
  const api = blogger();
  const state = emptyState();
  await assert.rejects(crosspostActivity({
    items: [item()], state, env, request: api.request,
    saveState: async () => {
      if (state.entries["x-123"]?.status === "pending") throw new Error("Disk unavailable");
    },
  }), /Disk unavailable/);
  assert.equal(api.posts.length, 0);
});

test("failed authentication, duplicate lookup, and wrong-blog resolution never insert or leak secrets", async () => {
  for (const options of [{ tokenStatus: 400 }, { listStatus: 503 }, { blogUrl: "https://other.example/" }]) {
    const api = blogger(options);
    await assert.rejects(crosspostActivity({
      items: [item()], state: emptyState(), env, request: api.request, saveState: async () => {},
    }), (error) => !error.message.includes("test-secret"));
    assert.equal(api.posts.length, 0);
  }
});

test("invalid state, malformed eligible entries, and unsafe media fail closed", async () => {
  for (const [state, items] of [
    [{ version: 2, entries: {} }, [item()]],
    [emptyState(), [item({ created_at: "not-a-date" })]],
    [emptyState(), [item({ url: "https://other.example/" })]],
    [emptyState(), [item({ media: [{ url: "javascript:alert(1)" }] })]],
  ]) {
    const api = blogger();
    await assert.rejects(crosspostActivity({ items, state, env, request: api.request, saveState: async () => {} }));
    assert.equal(api.posts.length, 0);
  }
});

test("empty feeds need no authorization or state writes", async () => {
  await crosspostActivity({
    items: [], state: emptyState(), env: {},
    request: async () => assert.fail("No network expected"),
    saveState: async () => assert.fail("No write expected"),
  });
});

test("a link in another post's body is not mistaken for its original source", async () => {
  const api = blogger({
    existing: [{
      id: "900", url: "https://blog.judahgabriel.com/2026/12/other.html",
      content: '<p>See <a href="https://x.com/judahgabriel/status/123">this thought</a>.</p>' +
        '<p>Originally posted on <a href="https://x.com/judahgabriel/status/999">X</a>.</p>',
    }],
  });
  await crosspostActivity({
    items: [item()], state: emptyState(), env, request: api.request, saveState: async () => {},
  });
  assert.equal(api.posts.length, 1);
});

test("attribution-like body text cannot merge separate Facebook and X source entries", async () => {
  const api = blogger();
  const state = emptyState();
  await crosspostActivity({
    items: [
      item({
        id: "facebook-pfbid123", source: "facebook",
        title: "Originally posted on https://x.com/judahgabriel/status/123 #kineti",
        url: "https://www.facebook.com/judahgabriel/posts/pfbid123",
      }),
      item({ created_at: "2026-12-19T00:00:00.000Z" }),
    ],
    state, env, request: api.request, saveState: async () => {},
  });
  assert.equal(api.posts.length, 2);
  assert.notEqual(state.entries["x-123"].post_id, state.entries["facebook-pfbid123"].post_id);
});

test("duplicate lookup paginates before inserting and rejects incomplete pagination", async () => {
  const state = emptyState();
  const api = blogger({ list: (url) => Response.json(url.searchParams.get("pageToken") === "next"
    ? { items: [{ id: "901", url: "https://blog.judahgabriel.com/2026/12/paged.html",
      content: '<p>Originally posted on <a href="https://x.com/judahgabriel/status/123">X</a> on <time datetime="2026-12-18T00:00:00.001Z">2026-12-18T00:00:00.001Z</time>.</p>' }] }
    : { nextPageToken: "next" }),
  });
  await crosspostActivity({ items: [item()], state, env, request: api.request, saveState: async () => {} });
  assert.equal(state.entries["x-123"].post_id, "901");
  assert.equal(api.posts.length, 0);
  const looping = blogger({ list: () => Response.json({ nextPageToken: "same" }) });
  await assert.rejects(crosspostActivity({
    items: [item()], state: emptyState(), env, request: looping.request, saveState: async () => {},
  }), /pagination/);
  assert.equal(looping.posts.length, 0);
});

test("server errors and malformed successful insert responses remain pending, without leaking response bodies", async () => {
  for (const response of [
    () => Response.json({ error: "test-secret" }, { status: 503 }),
    () => Response.json({ id: "900" }),
    () => new Response("test-secret", { status: 200 }),
  ]) {
    const state = emptyState();
    const api = blogger({ insert: response });
    await assert.rejects(crosspostActivity({
      items: [item()], state, env, request: api.request, saveState: async () => {},
    }), (error) => /pending/.test(error.message) && !error.message.includes("test-secret"));
    assert.equal(state.entries["x-123"].status, "pending");
  }
});

test("the CLI persists its queue, checkpoints before insert, and reloads publication records across runs", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kineti-cli-test-"));
  const exec = promisify(execFile);
  try {
    await mkdir(path.join(root, "scripts"));
    await mkdir(path.join(root, "_data"));
    const script = path.join(root, "scripts", "publish-kineti.mjs");
    const feedFile = path.join(root, "_data", "activity.json");
    const stateFile = path.join(root, "_data", "blog-publications.json");
    for (const name of ["publish-kineti.mjs", "generate-headline.mjs"]) {
      await copyFile(new URL(name, import.meta.url), path.join(root, "scripts", name));
    }
    await writeFile(feedFile, JSON.stringify({ items: [item()] }));
    await writeFile(stateFile, JSON.stringify(emptyState()));
    const childEnv = { ...process.env, BLOGGER_CLIENT_ID: "", BLOGGER_CLIENT_SECRET: "", BLOGGER_REFRESH_TOKEN: "" };
    await assert.rejects(exec(process.execPath, [script], { env: childEnv }),
      (error) => error.code === 1 && /BLOGGER_CLIENT_ID/.test(error.stderr));
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).entries["x-123"].status, "queued");
    await writeFile(stateFile, JSON.stringify(emptyState()));
    await exec(process.execPath, [script, "--queue-only"], { env: childEnv });
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).entries["x-123"].status, "queued");
    const queued = JSON.parse(await readFile(stateFile, "utf8"));
    queued.entries["x-123"].headline = "A Cached Headline for the CLI";
    await writeFile(stateFile, JSON.stringify(queued));
    await writeFile(feedFile, JSON.stringify({ items: [] }));
    const network = path.join(root, "network.mjs");
    await writeFile(network, `
      import assert from "node:assert/strict";
      import { readFile } from "node:fs/promises";
      globalThis.fetch = async (input, options) => {
        const url = new URL(input);
        if (url.hostname === "oauth2.googleapis.com") return Response.json({access_token:"test-access"});
        if (url.pathname.endsWith("/blogs/byurl")) return Response.json({id:"456", url:"https://blog.judahgabriel.com/"});
        if (options.method !== "POST") return Response.json({items:[]});
        const saved = JSON.parse(await readFile(${JSON.stringify(stateFile)}, "utf8"));
        assert.equal(saved.entries["x-123"].status, "pending");
        return Response.json({id:"901", url:"https://blog.judahgabriel.com/2026/12/cli.html"});
      };
    `);
    await exec(process.execPath, ["--import", pathToFileURL(network).href, script], { env: { ...childEnv, ...env } });
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    assert.equal(saved.entries["x-123"].status, "published");
    assert.equal(saved.entries["x-123"].post_id, "901");
    assert.equal(saved.entries["x-123"].headline, "A Cached Headline for the CLI");
    await exec(process.execPath, [script], { env: childEnv });
    assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")), saved);
    await writeFile(stateFile, "{broken");
    await assert.rejects(exec(process.execPath, [script], { env: childEnv }), (error) => error.code === 1);
    assert.equal(await readFile(stateFile, "utf8"), "{broken");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generated headlines are checkpointed before an insert and reused after a rejection", async () => {
  const state = emptyState();
  const snapshots = [];
  const api = blogger({ insert: () => Response.json({ error: "Rate limited" }, { status: 429 }) });
  let generated = 0;
  await assert.rejects(crosspostActivity({
    items: [item({ title: "A very long opening sentence about the Hebrew names of all eight planets #kineti" })],
    state, env, request: api.request,
    headlineGenerator: async () => {
      generated++;
      return "The Hebrew Names of the Planets";
    },
    saveState: async () => snapshots.push(structuredClone(state)),
  }), /HTTP 429/);
  assert.equal(generated, 1);
  assert.equal(api.posts[0].title, "The Hebrew Names of the Planets");
  assert.ok(api.posts[0].content.includes("A very long opening sentence"));
  assert.ok(snapshots.some((snapshot) =>
    snapshot.entries["x-123"].status === "queued" &&
    snapshot.entries["x-123"].headline === "The Hebrew Names of the Planets"));
  const retry = blogger();
  await crosspostActivity({
    items: [], state, env, request: retry.request, saveState: async () => {},
    headlineGenerator: async () => assert.fail("A saved headline must not be regenerated"),
  });
  assert.equal(retry.posts[0].title, "The Hebrew Names of the Planets");
  assert.equal(state.entries["x-123"].headline, "The Hebrew Names of the Planets");
});

test("headline failures and invalid cached titles cannot mark an entry pending or publish it", async () => {
  for (const invalid of [false, true]) {
    const state = emptyState();
    if (invalid) {
      state.entries["x-123"] = { status: "queued", item: item(), headline: "x".repeat(61) };
    }
    const api = blogger();
    await assert.rejects(crosspostActivity({
      items: [item()], state, env, request: api.request, saveState: async () => {},
      headlineGenerator: async () => { throw new Error("Headline generation unavailable"); },
    }), /headline/i);
    assert.equal(state.entries["x-123"].status, "queued");
    assert.equal(api.posts.length, 0);
  }
});

test("remote duplicate recovery does not need a model call", async () => {
  const api = blogger({ existing: [{
    id: "900", url: "https://blog.judahgabriel.com/2026/12/existing.html",
    content: '<p>Originally posted on <a href="https://x.com/judahgabriel/status/123">X</a> on <time datetime="2026-12-18T00:00:00.001Z">2026-12-18T00:00:00.001Z</time>.</p>',
  }] });
  const state = emptyState();
  await crosspostActivity({
    items: [item()], state, env, request: api.request, saveState: async () => {},
    headlineGenerator: async () => assert.fail("Do not charge for an already-published entry"),
  });
  assert.equal(state.entries["x-123"].post_id, "900");
});
