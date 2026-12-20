// Multi-AI Chat core logic. Pure functions only: no DOM, no storage, no network.

export const KINDS = {
  echo: "Echo (offline demo, no network)",
  openai: "OpenAI-compatible (Ollama, LM Studio, OpenAI, Groq, OpenRouter, xAI ...)",
  anthropic: "Anthropic Messages API",
};

export const DEFAULT_BASE = {
  echo: "",
  openai: "http://localhost:11434/v1",
  anthropic: "https://api.anthropic.com",
};

export const ANTHROPIC_VERSION = "2023-06-01";
export const MAX_TOKENS = 1024;

/** Checks a model entry and returns a cleaned copy. Throws with a readable message. */
export function cleanModel(m) {
  const kind = String(m.kind ?? "");
  if (!(kind in KINDS)) throw new Error(`unknown provider type: ${kind || "(none)"}`);
  const label = String(m.label ?? "").trim();
  if (!label) throw new Error("give the model a name");
  const model = String(m.model ?? "").trim();
  if (kind !== "echo" && !model) throw new Error("give the model ID, for example llama3.2");
  let baseUrl = "";
  if (kind !== "echo") {
    baseUrl = String(m.baseUrl ?? "").trim().replace(/\/+$/, "") || DEFAULT_BASE[kind];
    let u;
    try {
      u = new URL(baseUrl);
    } catch {
      throw new Error(`not a web address: ${baseUrl}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("the address must start with http:// or https://");
  }
  return { id: String(m.id ?? ""), label, kind, baseUrl, model, enabled: m.enabled !== false };
}

/**
 * The messages to send to one model: every earlier turn it answered, then the new prompt.
 * Turns where this model failed are left out so the history alternates user / assistant.
 */
export function historyFor(session, modelId, prompt) {
  const messages = [];
  for (const turn of session.turns) {
    const reply = turn.replies[modelId];
    if (reply && !reply.error && typeof reply.text === "string") {
      messages.push({ role: "user", content: turn.prompt }, { role: "assistant", content: reply.text });
    }
  }
  messages.push({ role: "user", content: prompt });
  return messages;
}

/** URL and fetch options for one chat request. ``key`` may be empty (local servers need none). */
export function buildRequest(model, messages, key = "") {
  const headers = { "content-type": "application/json" };
  if (model.kind === "openai") {
    if (key) headers.authorization = `Bearer ${key}`;
    return {
      url: `${model.baseUrl}/chat/completions`,
      init: { method: "POST", headers, body: JSON.stringify({ model: model.model, messages, stream: false }) },
    };
  }
  if (model.kind === "anthropic") {
    if (key) headers["x-api-key"] = key;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
    // Anthropic refuses calls from a web page unless this header says the caller knows the key is visible to the page.
    headers["anthropic-dangerous-direct-browser-access"] = "true";
    return {
      url: `${model.baseUrl}/v1/messages`,
      init: { method: "POST", headers, body: JSON.stringify({ model: model.model, max_tokens: MAX_TOKENS, messages }) },
    };
  }
  throw new Error(`no network request for provider type ${model.kind}`);
}

/** The reply text from a provider's JSON answer, or an Error carrying the provider's message. */
export function parseResponse(kind, status, data) {
  const providerMessage = data?.error?.message ?? (typeof data?.error === "string" ? data.error : null);
  if (status < 200 || status >= 300) {
    throw new Error(`HTTP ${status}${providerMessage ? `: ${providerMessage}` : ""}`);
  }
  if (providerMessage) throw new Error(providerMessage);
  if (kind === "openai") {
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("the answer had no choices[0].message.content");
    return text;
  }
  if (kind === "anthropic") {
    if (!Array.isArray(data?.content)) throw new Error("the answer had no content list");
    return data.content.filter((b) => b?.type === "text").map((b) => b.text).join("");
  }
  throw new Error(`cannot read answers from provider type ${kind}`);
}

/** The offline demo model: repeats the prompt with simple counts, so the app works with no network. */
export function echoReply(messages) {
  const prompt = messages[messages.length - 1].content;
  const words = prompt.trim() ? prompt.trim().split(/\s+/).length : 0;
  const turn = messages.filter((m) => m.role === "user").length;
  return `Echo (turn ${turn}): "${prompt}" (${words} word${words === 1 ? "" : "s"}, ${[...prompt].length} characters)`;
}

export function newSession(id, created, models) {
  return { id, created, title: "", models: models.map((m) => ({ ...m })), turns: [] };
}

/** Adds a turn with a pending reply for each model and returns the new session (no mutation). */
export function addTurn(session, prompt, modelIds) {
  const replies = Object.fromEntries(modelIds.map((id) => [id, { pending: true }]));
  const title = session.title || prompt.trim().slice(0, 60);
  return { ...session, title, turns: [...session.turns, { prompt, replies }] };
}

/** Stores one model's reply (``{text, ms}`` or ``{error, ms}``) in the given turn. */
export function setReply(session, turnIndex, modelId, reply) {
  const turns = session.turns.map((t, i) =>
    i === turnIndex ? { ...t, replies: { ...t.replies, [modelId]: { ...reply } } } : t,
  );
  return { ...session, turns };
}

export function exportMarkdown(session) {
  const names = Object.fromEntries(session.models.map((m) => [m.id, m]));
  const lines = [`# ${session.title || "Chat"}`, "", `Started ${session.created}`, ""];
  session.turns.forEach((turn, i) => {
    lines.push(`## Prompt ${i + 1}`, "", turn.prompt, "");
    for (const [id, reply] of Object.entries(turn.replies)) {
      const m = names[id];
      const who = m ? `${m.label}${m.model ? ` (${m.model})` : ""}` : id;
      lines.push(`### ${who}`, "");
      if (reply.error) lines.push(`_Error: ${reply.error}_`);
      else if (reply.pending) lines.push("_No answer yet_");
      else lines.push(reply.text);
      lines.push("");
    }
  });
  return lines.join("\n");
}

/** JSON export without anything secret: sessions never hold API keys. */
export function exportJSON(session) {
  return JSON.stringify(session, null, 2);
}

/** Reads saved sessions, dropping anything unreadable instead of failing. */
export function loadSessions(text) {
  let data;
  try {
    data = JSON.parse(text ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.filter(
    (s) => s && typeof s.id === "string" && Array.isArray(s.turns) && Array.isArray(s.models),
  ).map((s) => ({
    ...s,
    // A reply still pending when the page closed will never arrive.
    turns: s.turns.map((t) => ({
      ...t,
      replies: Object.fromEntries(
        Object.entries(t.replies ?? {}).map(([id, r]) => [id, r?.pending ? { error: "interrupted (page closed)" } : r]),
      ),
    })),
  }));
}
