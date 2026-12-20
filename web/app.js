// Multi-AI Chat page: wires the DOM, localStorage and fetch to the pure logic in chat.js.
import {
  KINDS, DEFAULT_BASE, addTurn, buildRequest, cleanModel, echoReply, exportJSON, exportMarkdown,
  historyFor, loadSessions, newSession, parseResponse, setReply,
} from "./chat.js";

const MODELS_KEY = "multiai.models";
const SESSIONS_KEY = "multiai.sessions";
const TIMEOUT_MS = 120_000;
const $ = (s) => document.querySelector(s);

// API keys live only in this map, for as long as the tab is open. They are never saved.
const keys = new Map();

function read(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked: keep working in memory */ }
}
function uid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function loadModels() {
  try {
    const list = JSON.parse(read(MODELS_KEY) ?? "null");
    if (Array.isArray(list)) return list.flatMap((m) => { try { return [cleanModel(m)]; } catch { return []; } });
  } catch { /* fall through */ }
  return [cleanModel({ id: "echo", label: "Echo", kind: "echo" })];
}

let models = loadModels();
let sessions = loadSessions(read(SESSIONS_KEY));
let current = sessions[0] ?? newSession(uid(), new Date().toISOString(), []);

const saveModels = () => write(MODELS_KEY, JSON.stringify(models));
function saveSessions() {
  const others = sessions.filter((s) => s.id !== current.id);
  sessions = current.turns.length ? [current, ...others] : others;
  write(SESSIONS_KEY, JSON.stringify(sessions));
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function renderModels() {
  const list = $("#models");
  list.replaceChildren();
  for (const m of models) {
    const on = el("input", { type: "checkbox", checked: m.enabled });
    on.setAttribute("aria-label", `Use ${m.label}`);
    on.addEventListener("change", () => { m.enabled = on.checked; saveModels(); render(); });
    const items = [el("label", {}, on, ` ${m.label}`),
      el("span", { className: "meta", textContent: m.kind === "echo" ? KINDS.echo : `${m.model} at ${m.baseUrl}` })];
    if (m.kind !== "echo") {
      const key = el("input", { type: "password", placeholder: "API key (memory only)", value: keys.get(m.id) ?? "" });
      key.setAttribute("aria-label", `API key for ${m.label}`);
      key.addEventListener("input", () => keys.set(m.id, key.value.trim()));
      items.push(key);
    }
    const del = el("button", { type: "button", textContent: "Remove" });
    del.setAttribute("aria-label", `Remove ${m.label}`);
    del.addEventListener("click", () => { models = models.filter((x) => x !== m); keys.delete(m.id); saveModels(); render(); });
    items.push(del);
    list.append(el("li", {}, ...items));
  }
  $("#model-count").textContent = models.filter((m) => m.enabled).length;
}

function renderHistory() {
  const sel = $("#history");
  sel.replaceChildren(el("option", { value: "", textContent: current.turns.length ? "(this chat)" : "(new chat)" }));
  for (const s of sessions) {
    if (s.id === current.id) continue;
    sel.append(el("option", { value: s.id, textContent: `${s.title || "Chat"} · ${s.created.slice(0, 10)}` }));
  }
}

function paneModels() {
  // Models used in this chat, then any enabled model not yet used.
  const used = current.models;
  const extra = models.filter((m) => m.enabled && !used.some((u) => u.id === m.id));
  return [...used, ...extra];
}

function renderPanes() {
  const panes = $("#panes");
  panes.replaceChildren();
  const list = paneModels();
  if (!list.length) {
    panes.append(el("p", { className: "empty", textContent: "Turn on at least one model under Models." }));
    return;
  }
  for (const m of list) {
    const pane = el("section", { className: "pane" },
      el("h2", {}, m.label, " ", el("small", { textContent: m.model || "offline" })));
    pane.dataset.model = m.id;
    let any = false;
    for (const turn of current.turns) {
      const r = turn.replies[m.id];
      if (!r) continue;
      any = true;
      pane.append(el("div", { className: "msg you", textContent: turn.prompt }));
      if (r.pending) pane.append(el("div", { className: "msg wait", textContent: "Waiting for an answer…" }));
      else if (r.error) pane.append(el("div", { className: "msg err", textContent: `Error: ${r.error}` }));
      else pane.append(el("div", { className: "msg bot", textContent: r.text }), el("div", { className: "ms", textContent: `${(r.ms / 1000).toFixed(1)} s` }));
    }
    if (!any) pane.append(el("p", { className: "empty", textContent: "No messages yet." }));
    panes.append(pane);
  }
}

function render() {
  renderModels();
  renderHistory();
  renderPanes();
}

async function ask(model, messages) {
  if (model.kind === "echo") return echoReply(messages);
  const { url, init } = buildRequest(model, messages, keys.get(model.id) ?? "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    return parseResponse(model.kind, res.status, data);
  } catch (e) {
    if (e.name === "AbortError") throw new Error("no answer within 2 minutes");
    if (e instanceof TypeError) throw new Error(`could not reach ${model.baseUrl} (server down, wrong address, or it does not allow calls from this page)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function send(prompt) {
  const targets = models.filter((m) => m.enabled);
  if (!targets.length || !prompt.trim()) return;
  for (const m of targets) {
    if (!current.models.some((u) => u.id === m.id)) current = { ...current, models: [...current.models, { ...m }] };
  }
  const histories = Object.fromEntries(targets.map((m) => [m.id, historyFor(current, m.id, prompt)]));
  current = addTurn(current, prompt, targets.map((m) => m.id));
  const index = current.turns.length - 1;
  saveSessions();
  render();
  await Promise.all(targets.map(async (m) => {
    const start = performance.now();
    let reply;
    try {
      reply = { text: await ask(m, histories[m.id]), ms: performance.now() - start };
    } catch (e) {
      reply = { error: e.message, ms: performance.now() - start };
    }
    current = setReply(current, index, m.id, reply);
    saveSessions();
    renderPanes();
  }));
}

function download(name, text, type) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

// --- wiring ----------------------------------------------------------------
for (const [kind, name] of Object.entries(KINDS)) $("#m-kind").append(el("option", { value: kind, textContent: name }));
$("#m-kind").value = "openai";
$("#m-kind").addEventListener("change", () => { $("#m-base").placeholder = DEFAULT_BASE[$("#m-kind").value] || "(none)"; });

$("#add-model").addEventListener("submit", (ev) => {
  ev.preventDefault();
  try {
    const m = cleanModel({ id: uid(), label: $("#m-label").value, kind: $("#m-kind").value, baseUrl: $("#m-base").value, model: $("#m-model").value });
    const key = $("#m-key").value.trim();
    if (key) keys.set(m.id, key);
    models.push(m);
    saveModels();
    $("#m-error").textContent = "";
    for (const id of ["#m-label", "#m-base", "#m-model", "#m-key"]) $(id).value = "";
    render();
  } catch (e) {
    $("#m-error").textContent = e.message;
  }
});

$("#ask").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const prompt = $("#prompt").value;
  $("#prompt").value = "";
  send(prompt);
});
$("#prompt").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); $("#ask").requestSubmit(); }
});

$("#new-chat").addEventListener("click", () => {
  saveSessions();
  current = newSession(uid(), new Date().toISOString(), []);
  render();
});
$("#history").addEventListener("change", () => {
  const picked = sessions.find((s) => s.id === $("#history").value);
  if (!picked) return;
  saveSessions();
  current = picked;
  render();
});
$("#delete-chat").addEventListener("click", () => {
  if (current.turns.length && !confirm("Delete this chat?")) return;
  sessions = sessions.filter((s) => s.id !== current.id);
  write(SESSIONS_KEY, JSON.stringify(sessions));
  current = sessions[0] ?? newSession(uid(), new Date().toISOString(), []);
  render();
});
const fileName = (ext) => `chat-${current.created.slice(0, 10)}.${ext}`;
$("#export-md").addEventListener("click", () => download(fileName("md"), exportMarkdown(current), "text/markdown"));
$("#export-json").addEventListener("click", () => download(fileName("json"), exportJSON(current), "application/json"));

render();
