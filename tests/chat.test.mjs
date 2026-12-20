import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANTHROPIC_VERSION, MAX_TOKENS, addTurn, buildRequest, cleanModel, echoReply, exportJSON, exportMarkdown,
  historyFor, loadSessions, newSession, parseResponse, setReply,
} from "../web/chat.js";

const llama = cleanModel({ id: "a", label: "Llama", kind: "openai", baseUrl: "http://localhost:11434/v1/", model: "llama3.2" });
const claude = cleanModel({ id: "b", label: "Claude", kind: "anthropic", model: "claude-test" });
const echo = cleanModel({ id: "e", label: "Echo", kind: "echo" });

test("cleanModel trims, fills defaults and rejects bad entries", () => {
  assert.equal(llama.baseUrl, "http://localhost:11434/v1");
  assert.equal(claude.baseUrl, "https://api.anthropic.com");
  assert.equal(echo.baseUrl, "");
  assert.equal(llama.enabled, true);
  assert.equal(cleanModel({ ...llama, enabled: false }).enabled, false);
  assert.throws(() => cleanModel({ label: "x", kind: "bard" }), /unknown provider/);
  assert.throws(() => cleanModel({ label: " ", kind: "echo" }), /name/);
  assert.throws(() => cleanModel({ label: "x", kind: "openai", model: "" }), /model ID/);
  assert.throws(() => cleanModel({ label: "x", kind: "openai", model: "m", baseUrl: "localhost:11434" }), /http/);
  assert.throws(() => cleanModel({ label: "x", kind: "openai", model: "m", baseUrl: "not a url" }), /web address/);
  assert.throws(() => cleanModel({ label: "x", kind: "openai", model: "m", baseUrl: "ftp://h" }), /http/);
});

test("OpenAI-compatible request: URL, body, bearer key only when given", () => {
  const msgs = [{ role: "user", content: "hi" }];
  const { url, init } = buildRequest(llama, msgs);
  assert.equal(url, "http://localhost:11434/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { model: "llama3.2", messages: msgs, stream: false });
  assert.equal(init.headers.authorization, undefined);
  assert.equal(buildRequest(llama, msgs, "sk-1").init.headers.authorization, "Bearer sk-1");
});

test("Anthropic request: URL, version, browser header, max_tokens", () => {
  const msgs = [{ role: "user", content: "hi" }];
  const { url, init } = buildRequest(claude, msgs, "k");
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(init.headers["x-api-key"], "k");
  assert.equal(init.headers["anthropic-version"], ANTHROPIC_VERSION);
  assert.equal(init.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.deepEqual(JSON.parse(init.body), { model: "claude-test", max_tokens: MAX_TOKENS, messages: msgs });
  assert.throws(() => buildRequest(echo, msgs), /no network request/);
});

test("parseResponse reads each format and surfaces provider errors", () => {
  assert.equal(parseResponse("openai", 200, { choices: [{ message: { content: "Hello" } }] }), "Hello");
  assert.equal(parseResponse("anthropic", 200, { content: [{ type: "text", text: "He" }, { type: "tool_use" }, { type: "text", text: "llo" }] }), "Hello");
  assert.throws(() => parseResponse("openai", 401, { error: { message: "bad key" } }), /HTTP 401: bad key/);
  assert.throws(() => parseResponse("openai", 500, null), /^Error: HTTP 500$/);
  assert.throws(() => parseResponse("openai", 200, { error: "model not found" }), /model not found/);
  assert.throws(() => parseResponse("openai", 200, { choices: [] }), /choices/);
  assert.throws(() => parseResponse("anthropic", 200, {}), /content list/);
});

test("echo model counts words, characters and turns", () => {
  assert.equal(echoReply([{ role: "user", content: "two words" }]), 'Echo (turn 1): "two words" (2 words, 9 characters)');
  assert.equal(
    echoReply([{ role: "user", content: "a" }, { role: "assistant", content: "x" }, { role: "user", content: "नमस्ते" }]),
    'Echo (turn 2): "नमस्ते" (1 word, 6 characters)',
  );
  assert.match(echoReply([{ role: "user", content: "  " }]), /0 words/);
});

test("turns, replies and per-model history", () => {
  let s = newSession("s1", "2026-12-20T08:00:00Z", [llama, claude]);
  s = addTurn(s, "First question", ["a", "b"]);
  assert.equal(s.title, "First question");
  assert.deepEqual(s.turns[0].replies, { a: { pending: true }, b: { pending: true } });
  const before = s;
  s = setReply(s, 0, "a", { text: "A1", ms: 10 });
  s = setReply(s, 0, "b", { error: "HTTP 401", ms: 5 });
  assert.deepEqual(before.turns[0].replies.a, { pending: true }, "setReply must not mutate");
  // Llama sees its own earlier answer; Claude, which failed, sees only the new prompt.
  assert.deepEqual(historyFor(s, "a", "Second"), [
    { role: "user", content: "First question" }, { role: "assistant", content: "A1" }, { role: "user", content: "Second" },
  ]);
  assert.deepEqual(historyFor(s, "b", "Second"), [{ role: "user", content: "Second" }]);
  s = addTurn(s, "Second", ["a"]);
  assert.equal(s.title, "First question", "title stays the first prompt");
  assert.deepEqual(historyFor(s, "a", "Third").length, 3, "a pending reply is not history");
});

test("Markdown export lists every reply, error and pending answer", () => {
  let s = newSession("s1", "2026-12-20T08:00:00Z", [llama, claude]);
  s = addTurn(s, "Q1", ["a", "b"]);
  s = setReply(s, 0, "a", { text: "A1", ms: 1 });
  s = setReply(s, 0, "b", { error: "HTTP 401: bad key", ms: 1 });
  s = addTurn(s, "Q2", ["a"]);
  const md = exportMarkdown(s);
  assert.match(md, /^# Q1\n/);
  assert.match(md, /## Prompt 1\n\nQ1\n\n### Llama \(llama3\.2\)\n\nA1\n\n### Claude \(claude-test\)\n\n_Error: HTTP 401: bad key_/);
  assert.match(md, /## Prompt 2\n\nQ2\n\n### Llama \(llama3\.2\)\n\n_No answer yet_/);
  assert.deepEqual(JSON.parse(exportJSON(s)), s);
});

test("loadSessions drops junk and marks interrupted replies", () => {
  assert.deepEqual(loadSessions("not json"), []);
  assert.deepEqual(loadSessions("{}"), []);
  assert.deepEqual(loadSessions(null), []);
  let s = addTurn(newSession("s1", "t", [llama]), "Q", ["a"]);
  const loaded = loadSessions(JSON.stringify([s, { id: 3 }, null, { id: "x", turns: "no", models: [] }]));
  assert.equal(loaded.length, 1);
  assert.deepEqual(loaded[0].turns[0].replies.a, { error: "interrupted (page closed)" });
});
