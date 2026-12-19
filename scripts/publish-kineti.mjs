#!/usr/bin/env node
import { readFile, writeFile, rename } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { generateHeadline, validateHeadline } from "./generate-headline.mjs";

const BASELINE = Date.parse("2026-12-18T00:00:00.000Z");
const BLOG = "https://blog.judahgabriel.com/";
const LABEL = "kineti-crosspost";
const DATA = new URL("../_data/", import.meta.url);
const STATE_FILE = new URL("blog-publications.json", DATA);
const REQUIRED = ["BLOGGER_CLIENT_ID", "BLOGGER_CLIENT_SECRET", "BLOGGER_REFRESH_TOKEN"];

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function sourceUrl(item) {
  const url = new URL(item.url);
  const valid = item.source === "x"
    ? url.hostname === "x.com" && /^\/(?:judahgabriel\/status|i\/web\/status)\/\d{1,25}$/.test(url.pathname)
    : item.source === "facebook" && url.hostname === "www.facebook.com" &&
      /^\/judahgabriel\/posts\/(?:pfbid[A-Za-z0-9]+|\d+)$/.test(url.pathname);
  if (!valid || url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid crosspost source URL.");
  }
  return url.href;
}

function eligible(item) {
  if (!["x", "facebook"].includes(item?.source) || typeof item.title !== "string" ||
      !item.title.toLowerCase().includes("#kineti")) return false;
  if (!Number.isFinite(Date.parse(item.created_at))) throw new Error("Invalid crosspost timestamp.");
  return Date.parse(item.created_at) > BASELINE;
}

function imageUrl(image, source) {
  const url = new URL(image?.url, "https://judahgabriel.github.io/");
  const valid = source === "facebook"
    ? url.origin === "https://judahgabriel.github.io" &&
      /^\/assets\/facebook\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/.test(url.pathname)
    : url.hostname === "pbs.twimg.com";
  if (!valid || url.protocol !== "https:" || url.port || url.username || url.password ||
      !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
      image.width < 1 || image.width > 20000 || image.height < 1 || image.height > 20000) {
    throw new Error("Invalid crosspost media.");
  }
  return url.href;
}

function textHtml(text) {
  return text.split(/\n\s*\n/).map((paragraph) => {
    const parts = paragraph.split(/(https?:\/\/[^\s<>"]+)/g);
    const html = parts.map((part, index) => {
      if (index % 2 === 0) return escapeHtml(part).replace(/\n/g, "<br>");
      return `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>`;
    }).join("");
    return `<p>${html}</p>`;
  }).join("\n");
}

function postContent(item) {
  if (typeof item.id !== "string" || !item.id.startsWith(`${item.source}-`) || !eligible(item)) {
    throw new Error("Invalid crosspost item.");
  }
  const url = sourceUrl(item);
  const source = item.source === "x" ? "X" : "Facebook";
  const text = item.title.replace(/#kineti/gi, "").trim();
  if (item.media != null && !Array.isArray(item.media)) throw new Error("Invalid crosspost media array.");
  const images = (item.media ?? []).map((image) => {
    const img = `<img src="${escapeHtml(imageUrl(image, item.source))}" alt="${escapeHtml(image.alt_text ?? "")}" width="${image.width}" height="${image.height}">`;
    return image.video || ["video", "animated_gif"].includes(image.type)
      ? `<p><a href="${escapeHtml(url)}">${img}</a><br><a href="${escapeHtml(url)}">Watch video on ${source}</a></p>`
      : `<p>${img}</p>`;
  });
  return [textHtml(text), ...images,
    `<p>Originally posted on <a href="${escapeHtml(url)}">${source}</a> on <time datetime="${escapeHtml(item.created_at)}">${escapeHtml(item.created_at)}</time>.</p>`,
  ].join("\n");
}

function bloggerPost(item, headline) {
  return {
    title: validateHeadline(headline),
    content: postContent(item),
    labels: [LABEL],
  };
}

function validateState(state) {
  if (state?.version !== 1 || !state.entries || typeof state.entries !== "object" || Array.isArray(state.entries)) {
    throw new Error("Invalid Blogger publication state; refusing to risk duplicate posts.");
  }
  for (const [id, entry] of Object.entries(state.entries)) {
    if (!entry || !["queued", "pending", "published"].includes(entry.status)) {
      throw new Error("Invalid Blogger publication entry.");
    }
    if (entry.status !== "published") {
      if (entry.item?.id !== id) throw new Error("Mismatched queued crosspost ID.");
      postContent(entry.item);
      if (entry.headline != null) validateHeadline(entry.headline);
    } else if (typeof entry.post_id !== "string" || !/^\d+$/.test(entry.post_id)) {
      throw new Error("Invalid published Blogger post ID.");
    }
  }
}

function postReference(post) {
  let url;
  try {
    url = new URL(post?.url);
  } catch {
    throw new Error("Invalid Blogger post response.");
  }
  if (!/^\d+$/.test(post.id ?? "") || url.hostname !== "blog.judahgabriel.com" ||
      !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error("Invalid Blogger post response.");
  }
  url.protocol = "https:";
  return { post_id: String(post.id), url: url.href };
}

async function queueActivity({ items, state, saveState }) {
  if (!Array.isArray(items)) throw new Error("Activity feed must contain an items array.");
  validateState(state);
  const candidates = items.filter(eligible);
  // Validate the complete batch before changing state or making any publishing requests.
  candidates.forEach(postContent);
  let changed = false;
  for (const item of candidates) {
    if (!Object.hasOwn(state.entries, item.id)) {
      state.entries[item.id] = { status: "queued", item };
      changed = true;
    }
  }
  if (changed) await saveState();
}

export async function crosspostActivity({
  items, state, env = process.env, request = fetch, saveState,
  headlineGenerator = (item) => generateHeadline(item, { env }),
}) {
  await queueActivity({ items, state, saveState });
  const queue = Object.values(state.entries).filter((entry) => entry.status !== "published")
    .sort((a, b) => Date.parse(a.item.created_at) - Date.parse(b.item.created_at));
  if (queue.length === 0) return;
  const missing = REQUIRED.filter((key) => !env[key]?.trim());
  if (missing.length) throw new Error(`Configure Actions secrets before publishing: ${missing.join(", ")}.`);

  async function jsonRequest(url, options, context) {
    let response;
    try {
      response = await request(url, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error(`${context} request failed or timed out.`);
    }
    if (!response.ok) {
      const error = new Error(`${context} returned HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error(`${context} returned invalid JSON.`);
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || body.error) {
      throw new Error(`${context} returned an invalid response.`);
    }
    return body;
  }

  const token = await jsonRequest("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.BLOGGER_CLIENT_ID, client_secret: env.BLOGGER_CLIENT_SECRET,
      refresh_token: env.BLOGGER_REFRESH_TOKEN, grant_type: "refresh_token",
    }).toString(),
  }, "Blogger authorization");
  if (typeof token.access_token !== "string" || !token.access_token.trim()) {
    throw new Error("Blogger authorization returned no access token.");
  }
  const headers = { Authorization: `Bearer ${token.access_token}`, Accept: "application/json" };
  const blog = await jsonRequest(
    `https://www.googleapis.com/blogger/v3/blogs/byurl?${new URLSearchParams({ url: BLOG })}`,
    { headers }, "Blogger blog lookup",
  );
  if (!/^\d+$/.test(blog.id ?? "") || new URL(blog.url).hostname !== "blog.judahgabriel.com") {
    throw new Error("Blogger resolved an unexpected blog.");
  }
  const postsUrl = `https://www.googleapis.com/blogger/v3/blogs/${blog.id}/posts`;
  const existing = [];
  const seenPages = new Set();
  let pageToken = "";
  do {
    const params = new URLSearchParams({ labels: LABEL, fetchBodies: "true", maxResults: "100", status: "live" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await jsonRequest(`${postsUrl}?${params}`, { headers }, "Blogger duplicate lookup");
    if (page.items != null && (!Array.isArray(page.items) ||
        page.items.some((post) => typeof post?.content !== "string"))) {
      throw new Error("Blogger duplicate lookup returned invalid posts.");
    }
    existing.push(...(page.items ?? []));
    pageToken = page.nextPageToken ?? "";
    if (typeof pageToken !== "string" || (pageToken && seenPages.has(pageToken)) || seenPages.size >= 100) {
      throw new Error("Blogger duplicate lookup pagination is incomplete.");
    }
    seenPages.add(pageToken);
  } while (pageToken);

  for (const entry of queue) {
    const { item } = entry;
    const source = sourceUrl(item);
    const found = existing.find((post) => {
      const footer = post.content.match(/<p\b[^>]*>\s*Originally posted on\s+<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>[^<]*<\/a>\s+on\s+<time\b[^>]*\bdatetime\s*=\s*["'][^"']+["'][^>]*>[^<]*<\/time>\.\s*<\/p>\s*$/i);
      return footer?.[1].replace(/&amp;/g, "&") === source;
    });
    if (found) {
      state.entries[item.id] = { status: "published", source_url: source, ...postReference(found) };
      await saveState();
      continue;
    }
    if (entry.status === "pending") {
      throw new Error(`Crosspost ${item.id} is pending after an uncertain response; manually verify Blogger before retrying.`);
    }
    if (!entry.headline) {
      entry.headline = validateHeadline(await headlineGenerator(item));
      await saveState();
    }
    const publication = bloggerPost(item, entry.headline);
    entry.status = "pending";
    await saveState();
    let post;
    try {
      post = await jsonRequest(`${postsUrl}?isDraft=false`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(publication),
      }, "Blogger publication");
      postReference(post);
    } catch (error) {
      // Only a definitive client rejection is safe to retry without manual reconciliation.
      if (error.status >= 400 && error.status < 500 && error.status !== 408) {
        entry.status = "queued";
        await saveState();
        throw error;
      }
      throw new Error(`Crosspost ${item.id} has an uncertain publication result and remains pending. Verify Blogger before retrying.`);
    }
    state.entries[item.id] = { status: "published", source_url: source, headline: entry.headline, ...postReference(post) };
    existing.push({ ...post, content: publication.content });
    await saveState();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--queue-only")) {
    throw new Error("Usage: node scripts/publish-kineti.mjs [--queue-only]");
  }
  const queueOnly = args[0] === "--queue-only";
  const feed = JSON.parse(await readFile(new URL("activity.json", DATA), "utf8"));
  const state = JSON.parse(await readFile(STATE_FILE, "utf8"));
  await (queueOnly ? queueActivity : crosspostActivity)({
    items: feed.items, state,
    saveState: async () => {
      const tmp = fileURLToPath(STATE_FILE) + ".tmp";
      await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      await rename(tmp, STATE_FILE);
    },
  });
  console.log(queueOnly ? "Eligible Kineti activity queued without publishing."
    : "Blogger crossposting complete; no unpublished matching entries remain.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`Blogger crossposting failed: ${error.message}`);
    process.exitCode = 1;
  });
}
