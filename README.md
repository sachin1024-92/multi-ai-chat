# Multi-AI Chat 🤖

> **Status: first working version (web).** A static web page that sends one prompt to several chat models and shows the answers side by side. The rest of the original plan (React/Next.js, a backend, voice, team chats, a Flutter app) is not built; see "What does not exist yet".

A chat page that asks **several AI models at once** and puts their answers next to each other, so you can compare them.

## What works now

- **Side-by-side answers**: one prompt goes to every model that is switched on, in parallel. Each model has its own column with its replies and how long each took.
- **Three kinds of model**:
  - **Echo**: a built-in offline demo that repeats your prompt with word and character counts. It needs no network, so the page works straight away.
  - **OpenAI-compatible servers**: anything that serves `POST <base>/chat/completions`. That covers free local servers such as [Ollama](https://ollama.com) (`http://localhost:11434/v1`) and LM Studio, and hosted services that use the same format (OpenAI, Groq, OpenRouter, xAI and others).
  - **Anthropic Messages API** (`POST <base>/v1/messages`).
- **Follow-up questions**: each model receives its own earlier answers as history. A model whose reply failed is not sent that turn, so its history stays valid.
- **Clear errors**: a refused key, an unknown model or an unreachable server shows as an error in that model's column only; the others carry on.
- **History**: chats are saved in your browser (localStorage) and can be reopened from "Past chats" or deleted. A reply that was still loading when the page closed is marked as interrupted.
- **Export** a chat as Markdown or JSON.
- Works at phone width and follows the system dark mode.

## Privacy and API keys

- The page has no server of its own. It talks only to the model addresses you add.
- **API keys are kept in memory only**, for as long as the tab is open. They are never written to localStorage or into exports, so you re-enter them after a reload. Model names and addresses are saved; keys are not.
- A key typed into a web page can be read by that page and by browser extensions. Use a key with a spending limit, or a local server that needs no key.

## Run it

It is plain HTML, CSS and JavaScript with no build step, but browsers do not load JavaScript modules from `file://`, so serve the folder:

```bash
git clone https://github.com/sachin1024-92/multi-ai-chat.git
cd multi-ai-chat/web
python3 -m http.server 8000     # then open http://localhost:8000
```

### Free local models with Ollama

1. Install Ollama and pull a model: `ollama pull llama3.2`
2. Allow calls from the page: start Ollama with `OLLAMA_ORIGINS=http://localhost:8000 ollama serve`
3. In the page, open **Models → Add a model**: type *OpenAI-compatible*, base address `http://localhost:11434/v1`, model ID `llama3.2`, no key.

Add a second local model (for example `ollama pull qwen2.5`) to compare two side by side.

### Hosted services

Add the service's base address (for example `https://api.groq.com/openai/v1` or `https://api.anthropic.com`), the model ID and your key. A service only works from a web page if it allows browser calls (CORS); if it does not, the column shows "could not reach ...". Hosted services usually charge for use.

## Tests

```bash
npm test                    # logic tests (node:test), no dependencies
npm install --no-save playwright && npx playwright install chromium
node tests/e2e.mjs          # drives the page in Chromium against mock providers
```

The browser check runs a mock OpenAI-compatible server and a mock Anthropic server on another port, adds models, sends prompts, checks a 401 error, follow-up history, the request headers, Markdown export, that keys never reach storage, reload, past chats, and phone width. CI runs both on every push and pull request.

## What does not exist yet

- Streaming (answers appear when complete)
- Markdown rendering of replies (shown as plain text)
- System prompts and per-model settings such as temperature
- The React/Next.js version, a backend, LangChain, voice, team chats and the Flutter app from the original plan
- It has only been tested against mock servers in CI, not against each hosted service.

## Contributing

Contributions are welcome! 
- Open an issue for bugs or feature requests
- Submit PRs for improvements

## Support This Project ❤️

If this tool helps you in your work or studies, please consider supporting its development:

[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-blue?logo=github)](https://github.com/sponsors/sachin1024-92)


## License

MIT License

## Connect

- YouTube: [@successtips1350](https://www.youtube.com/@successtips1350)
- GitHub: sachin1024-92

---

*Built with passion for productivity and AI accessibility.*