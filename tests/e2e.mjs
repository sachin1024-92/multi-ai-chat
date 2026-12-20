// Browser check: serves web/ and a mock chat API on another port (so CORS is exercised),
// then drives the page with Playwright (Chromium). Run: node tests/e2e.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("../web/", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const site = createServer(async (req, res) => {
  const path = normalize(join(root, req.url === "/" ? "index.html" : req.url.split("?")[0]));
  if (!path.startsWith(root)) return res.writeHead(403).end();
  try {
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(await readFile(path));
  } catch {
    res.writeHead(404).end();
  }
});

// Mock providers. "llama-ok" answers, "llama-bad" refuses with 401, /v1/messages answers like Anthropic.
const seen = [];
const api = createServer(async (req, res) => {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  seen.push({ path: req.url, headers: req.headers, body });
  const last = body.messages.at(-1).content;
  const json = (status, data) => res.writeHead(status, { ...cors, "content-type": "application/json" }).end(JSON.stringify(data));
  if (req.url === "/v1/chat/completions") {
    if (body.model === "llama-bad") return json(401, { error: { message: "invalid key" } });
    return json(200, { choices: [{ message: { role: "assistant", content: `Llama heard "${last}" with ${body.messages.length} messages` } }] });
  }
  if (req.url === "/v1/messages") {
    return json(200, { content: [{ type: "text", text: `Claude heard "${last}"` }] });
  }
  json(404, { error: { message: "no such path" } });
});

const listen = (s) => new Promise((ok) => s.listen(0, "127.0.0.1", () => ok(s.address().port)));
const url = `http://127.0.0.1:${await listen(site)}/`;
const apiBase = `http://127.0.0.1:${await listen(api)}`;

const browser = await chromium.launch();
const errors = [];
try {
  const page = await browser.newPage({ acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("401") && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  await page.goto(url);

  // Works offline out of the box with the Echo model.
  assert.equal(await page.textContent("#model-count"), "1");
  await page.fill("#prompt", "hello there");
  await page.click("#send");
  await page.locator('.pane[data-model="echo"] .msg.bot').waitFor();
  assert.equal(await page.textContent('.pane[data-model="echo"] .msg.bot'), 'Echo (turn 1): "hello there" (2 words, 11 characters)');

  // Add three models; a bad address is refused with a message.
  await page.click("summary");
  const add = async (label, kind, base, model, key = "") => {
    await page.fill("#m-label", label);
    await page.selectOption("#m-kind", kind);
    await page.fill("#m-base", base);
    await page.fill("#m-model", model);
    await page.fill("#m-key", key);
    await page.click("#add-model button");
  };
  await add("Broken", "openai", "localhost:1", "x");
  assert.match(await page.textContent("#m-error"), /http/);
  await page.fill("#m-label", "");
  await add("Llama", "openai", `${apiBase}/v1`, "llama-ok");
  await add("Locked", "openai", `${apiBase}/v1`, "llama-bad", "wrong-key");
  await add("Claude", "anthropic", apiBase, "claude-test", "test-key");
  assert.equal(await page.textContent("#model-count"), "4");
  assert.equal(await page.textContent("#m-error"), "");

  // One prompt goes to all four; the 401 shows as an error in its own pane only.
  await page.fill("#prompt", "Compare A and B");
  await page.press("#prompt", "Control+Enter");
  await page.waitForFunction(() => document.querySelectorAll(".msg.wait").length === 0);
  const pane = (label) => page.locator(".pane", { has: page.locator("h2", { hasText: label }) });
  assert.equal(await pane("Llama").locator(".msg.bot").last().textContent(), 'Llama heard "Compare A and B" with 1 messages');
  assert.equal(await pane("Claude").locator(".msg.bot").last().textContent(), 'Claude heard "Compare A and B"');
  assert.equal(await pane("Locked").locator(".msg.err").textContent(), "Error: HTTP 401: invalid key");
  assert.equal(await pane("Echo").locator(".msg.bot").count(), 2);

  const claudeCall = seen.find((r) => r.path === "/v1/messages");
  assert.equal(claudeCall.headers["x-api-key"], "test-key");
  assert.equal(claudeCall.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(seen.find((r) => r.body.model === "llama-bad").headers.authorization, "Bearer wrong-key");
  assert.equal(seen.find((r) => r.body.model === "llama-ok").headers.authorization, undefined);

  // Follow-up: each model gets its own history.
  await page.fill("#prompt", "And C?");
  await page.click("#send");
  await page.waitForFunction(() => document.querySelectorAll(".msg.wait").length === 0);
  assert.equal(await pane("Llama").locator(".msg.bot").last().textContent(), 'Llama heard "And C?" with 3 messages');
  assert.equal(seen.filter((r) => r.body.model === "llama-bad").at(-1).body.messages.length, 1);

  // Export Markdown
  const [md] = await Promise.all([page.waitForEvent("download"), page.click("#export-md")]);
  const text = await readFile(await md.path(), "utf8");
  assert.match(text, /^# hello there/);
  assert.match(text, /### Claude \(claude-test\)\n\nClaude heard "And C\?"/);
  assert.match(text, /_Error: HTTP 401: invalid key_/);
  assert.doesNotMatch(text, /test-key|wrong-key/);

  // Reload: chat and models survive, keys do not.
  await page.reload();
  assert.equal(await page.locator(".pane").count(), 4);
  assert.equal(await pane("Llama").locator(".msg.bot").count(), 2);
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes("test-key"), "keys must never be stored");
  await page.click("summary");
  assert.equal(await page.inputValue('input[aria-label="API key for Claude"]'), "");

  // New chat, then switch back through Past chats; delete.
  await page.click("#new-chat");
  assert.equal(await page.locator(".msg").count(), 0);
  await page.selectOption("#history", { index: 1 });
  assert.equal(await pane("Llama").locator(".msg.bot").count(), 2);
  await page.click("#delete-chat");
  assert.equal(await page.locator("#history option").count(), 1);

  // Phone width: no sideways scrolling.
  await page.setViewportSize({ width: 360, height: 740 });
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
      .map((e) => `${e.tagName}.${e.className}#${e.id}`));
  assert.deepEqual(wide, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  assert.deepEqual(errors, []);
  console.log("e2e ok");
} finally {
  await browser.close();
  site.close();
  api.close();
}
