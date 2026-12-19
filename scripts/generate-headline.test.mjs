import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { generateHeadline } from "./generate-headline.mjs";

function copilot({ content = '{"title":"The Hebrew Names of the Planets"}', error } = {}) {
  const calls = {};
  return {
    calls,
    createClient: async (options) => {
      calls.client = options;
      return {
        createSession: async (config) => {
          calls.session = config;
          if (error) throw error;
          return {
            sendAndWait: async (message, timeout) => {
              calls.message = message;
              calls.timeout = timeout;
              return { data: { content } };
            },
          };
        },
        stop: async () => { calls.stopped = true; },
      };
    },
  };
}

test("Copilot receives only source data in a tool-free session and returns a short headline", async () => {
  const api = copilot();
  const title = await generateHeadline({
    title: "Hebrew has its own names for the planets. #KiNeTi",
    media: [{ alt_text: "A chart of the Hebrew planet names", url: "/assets/facebook/planets.jpg" }],
  }, {
    env: {
      GITHUB_TOKEN: "test-token", BLOGGER_CLIENT_SECRET: "must-not-be-shared",
      GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "example/site",
    },
    createClient: api.createClient,
  });
  assert.equal(title, "The Hebrew Names of the Planets");
  assert.equal(api.calls.client.mode, "empty");
  assert.deepEqual(api.calls.client.github, { token: "test-token", useLoggedInUser: false });
  assert.equal(api.calls.client.runtime.kind, "spawned-stdio");
  assert.equal(api.calls.client.runtime.env.BLOGGER_CLIENT_SECRET, undefined);
  assert.equal(api.calls.client.runtime.env.GITHUB_TOKEN, undefined);
  assert.equal(api.calls.client.runtime.env.GITHUB_ACTIONS, "true");
  assert.equal(api.calls.client.runtime.env.GITHUB_REPOSITORY, "example/site");
  assert.equal(api.calls.client.runtime.workingDirectory, api.calls.client.runtime.baseDirectory);
  assert.deepEqual(api.calls.session.tools.availableTools, []);
  assert.deepEqual(api.calls.session.permissions.onRequest({ kind: "read" }), { kind: "denied-by-rules" });
  assert.equal(api.calls.session.systemMessage.mode, "replace");
  assert.equal(api.calls.session.model, "claude-haiku-4.5");
  assert.equal(api.calls.message.responseSchema.additionalProperties, false);
  const source = JSON.parse(api.calls.message.prompt);
  assert.equal(source.text, "Hebrew has its own names for the planets.");
  assert.deepEqual(source.image_descriptions, ["A chart of the Hebrew planet names"]);
  assert.ok(!JSON.stringify(api.calls.message).includes("must-not-be-shared"));
  assert.equal(api.calls.stopped, true);
  assert.equal(api.calls.timeout, 60000);
  await assert.rejects(access(api.calls.client.runtime.baseDirectory), { code: "ENOENT" });
});

test("headline limits reject unusable output rather than truncating or publishing it", async () => {
  for (const content of [
    "", "Not JSON", '```json\n{"title":"A title"}\n```',
    '{"title":""}', '{"title":42}', '{"title":"Line one\\nLine two"}',
    '{"title":"First\\u2028Second"}', '{"title":"First\\u2029Second"}',
    '{"title":"<b>A title</b>"}', '{"title":"A title #kineti"}',
    JSON.stringify({ title: "x".repeat(61) }),
  ]) {
    const api = copilot({ content });
    await assert.rejects(generateHeadline({ title: "Some source text #kineti" }, {
      env: { GITHUB_TOKEN: "test-token" }, createClient: api.createClient,
    }), /headline|response/i);
    assert.equal(api.calls.stopped, true);
  }
  const api = copilot({ content: JSON.stringify({ title: "x".repeat(60) }) });
  assert.equal((await generateHeadline({ title: "Source #kineti" }, {
    env: { GITHUB_TOKEN: "test-token" }, createClient: api.createClient,
  })).length, 60);
});

test("missing authentication and model failures surface without leaking credentials", async () => {
  await assert.rejects(generateHeadline({ title: "Source #kineti" }, {
    env: {}, createClient: async () => assert.fail("Must fail before starting Copilot"),
  }), /GITHUB_TOKEN/);
  const api = copilot({ error: new Error("Authorization failed: test-secret") });
  await assert.rejects(generateHeadline({ title: "Source #kineti" }, {
    env: { GITHUB_TOKEN: "test-secret" }, createClient: api.createClient,
  }), (error) => /Copilot/.test(error.message) && !error.message.includes("test-secret"));
  assert.equal(api.calls.stopped, true);
  await assert.rejects(access(api.calls.client.runtime.baseDirectory), { code: "ENOENT" });
});
