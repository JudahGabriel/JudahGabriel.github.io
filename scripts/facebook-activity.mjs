import { readFile } from "node:fs/promises";

const SOURCE_FILE = new URL("../_data/facebook.json", import.meta.url);
const PROFILE = "https://www.facebook.com/judahgabriel/";

export function normalizeFacebookItems(items) {
  if (!Array.isArray(items)) throw new Error("Facebook source must contain an items array.");
  const seen = new Set();
  const normalized = [];
  for (const item of items) {
    let url;
    try {
      url = new URL(item?.url);
    } catch {
      throw new Error("Invalid Facebook post URL.");
    }
    const match = url.pathname.match(/^\/judahgabriel\/posts\/(pfbid[A-Za-z0-9]+|[0-9]+)\/?$/);
    if (url.origin !== "https://www.facebook.com" || url.username || url.password || !match) {
      throw new Error("Invalid Facebook post URL: expected a post on the configured public profile.");
    }
    if (typeof item.created_at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(item.created_at) ||
        Number.isNaN(Date.parse(item.created_at)) ||
        new Date(`${item.created_at.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== item.created_at.slice(0, 10)) {
      throw new Error("Invalid Facebook post timestamp: include the original time and timezone.");
    }
    if (item.title != null && typeof item.title !== "string") {
      throw new Error("Invalid Facebook post text.");
    }
    const title = item.title?.replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() || null;
    if (item.media != null && !Array.isArray(item.media)) throw new Error("Invalid Facebook images.");
    const media = (item.media ?? []).map((image) => {
      if (!/^\/assets\/facebook\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/.test(image?.url ?? "") ||
          !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
          image.width < 1 || image.width > 20000 || image.height < 1 || image.height > 20000 ||
          (image.alt_text != null && typeof image.alt_text !== "string")) {
        throw new Error("Invalid Facebook image: save it locally with valid dimensions and alt text.");
      }
      return {
        url: image.url, width: image.width, height: image.height,
        alt_text: image.alt_text?.trim() || "Image attached to Facebook post",
      };
    });
    if (!title && media.length === 0) throw new Error("Facebook post has neither text nor images.");
    const id = `facebook-${match[1]}`;
    if (seen.has(id)) continue;
    seen.add(id);
    normalized.push({
      id, source: "facebook", kind: "facebook", label: "Facebook post",
      action: "Posted on", context: "Facebook", context_url: PROFILE,
      title, media, url: `${PROFILE}posts/${match[1]}`,
      created_at: new Date(item.created_at).toISOString(),
    });
  }
  return normalized.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30);
}

export async function fetchFacebookActivity(file = SOURCE_FILE) {
  const data = JSON.parse(await readFile(file, "utf8"));
  return normalizeFacebookItems(data?.items);
}
