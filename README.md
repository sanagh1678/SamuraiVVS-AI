# SamuraiVVS-AI

**A privacy-first summarizer for long emails, support tickets and documents. It runs entirely on your machine.**

A Chrome extension (Manifest V3) sends the text you select, or the page you are on, to a small local Node.js API. The API summarizes it with a local LLM through [Ollama](https://ollama.com). No source text leaves your computer and no API keys are involved.

<!-- Add a screenshot or short GIF of the popup here, for example docs/demo.png, then uncomment:
![SamuraiVVS-AI popup](docs/demo.png)
-->

## Why I built it

My work means reading very long ticket and email threads, often containing customer data. Reading them end to end is slow, and pasting them into a third-party AI tool is not always acceptable. SamuraiVVS-AI keeps the data local and is deliberately conservative: it compresses text without adding, correcting or guessing anything.

## Features

- Summarizes the selected text, the visible text of the current page, or pasted text
- Three summary sizes: short, balanced, detailed
- Handles long threads by splitting them into chunks and merging the partial summaries
- Strips quoted reply lines (`>`) from email threads so repeated history is not summarized again
- Fails visibly: if the model is unavailable, the popup says so instead of presenting a weak result as a summary
- `/health` endpoint that reports whether Ollama is reachable and whether the model is installed
- Small HTTP API that other clients can reuse

## Architecture

```text
Chrome tab
   |  selected text / visible page text
   v
Extension popup (Manifest V3)
   |  POST /api/summarize
   v
Node.js + Express API  (127.0.0.1:8787, local only)
   |
   |-- normalize: strip quoted replies, collapse whitespace
   |-- chunk: split on line boundaries to fit the model's context window
   |-- map: summarize each chunk with Ollama
   |-- reduce: merge the partial summaries into one summary
   |
   '-- if the model call fails: extractive fallback + a visible warning
```

## Engineering decisions

| Decision | Reason | Trade-off |
|---|---|---|
| Local model through Ollama, not a hosted API | Ticket and email text can contain customer data, so it stays on the machine | Smaller models are slower and less accurate than hosted ones |
| Separate local server instead of calling the model from the extension | Keeps model configuration out of the extension, gives a reusable API, and keeps the extension simple | The user has to start the server |
| Server binds to `127.0.0.1` only | The API is never exposed to the network | No remote or shared use without adding authentication |
| Strict system prompt and temperature 0.1 | The goal is faithfulness, not fluent rewriting: no new facts, keep dates, numbers, decisions and action items | Summaries can read less smoothly |
| Explicit context window (`num_ctx`) plus map-reduce chunking | Ollama silently truncates input that exceeds its context window, which drops the end of long threads | More model calls, so longer waits on very long input |
| Extractive fallback that is labelled as one | The tool stays usable without a model, and the user is never misled about what they are reading | Lower quality than a model summary |
| Output sanity check | A "summary" nearly as long as a long source is almost certainly an echo, so the user gets a warning | Heuristic only |

## A bug worth documenting: the summarizer that returned its own input

**Symptom.** The popup returned the text I pasted, almost unchanged.

**Root cause.** Two problems combined:
1. The model call was wrapped in a `catch` that swallowed the error. When Ollama was not running, the failure was invisible and the server quietly switched to the fallback.
2. The fallback returned the whole input whenever the text split into fewer sentences than its limit. Tickets and threads are separated by line breaks rather than full stops, so they counted as one "sentence" and came back whole.

**Fix.**
- Failures are logged, returned to the client as a warning and shown in the popup
- `/health` reports the state of Ollama
- The fallback treats line breaks as boundaries and always compresses
- A regression test covers the ticket-style input that triggered the bug

**Takeaway.** A system that fails silently is worse than one that fails loudly, and a fallback must never pretend to be the real thing.

## Getting started

### Requirements

- Google Chrome (Manifest V3)
- Node.js 18+
- [Ollama](https://ollama.com) for model-based summaries

### 1. Start the model

```bash
ollama pull llama3.2:3b
```

### 2. Start the server

```bash
cd server
npm install
npm start
```

The API listens on `http://127.0.0.1:8787`. Open `http://127.0.0.1:8787/health` to confirm Ollama is reachable and the model is installed.

### 3. Load the extension

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `extension` folder
4. Open an email, ticket or document, click the extension icon, choose **Use current page** or paste text, then click **Summarize**

## Configuration

Set these as environment variables before `npm start`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Server port |
| `MAX_INPUT_CHARS` | `300000` | Reject input longer than this |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Where Ollama is running |
| `OLLAMA_MODEL` | `llama3.2:3b` | Model to use, for example `llama3.1:8b` for better quality |
| `OLLAMA_NUM_CTX` | `8192` | Context window requested from Ollama; lower it if memory is tight |
| `CHUNK_CHARS` | `10000` | Maximum characters per chunk |
| `OLLAMA_TIMEOUT_MS` | `120000` | Per-call timeout |

```powershell
# Windows PowerShell
$env:OLLAMA_MODEL="llama3.1:8b"; npm start
```

```bash
# macOS / Linux
OLLAMA_MODEL=llama3.1:8b npm start
```

## API

### `POST /api/summarize`

```json
{ "text": "Long source text...", "maxLength": "balanced" }
```

`maxLength` is `short`, `balanced` or `detailed`.

Response:

```json
{
  "summary": "...",
  "method": "ollama",
  "model": "llama3.2:3b",
  "chunks": 1,
  "warning": null,
  "sourceCharacters": 12345
}
```

`method` is `ollama` or `extractive-fallback`. When the model is unavailable, `warning` explains why.

### `GET /health`

Returns the server status and the state of Ollama (reachable, model installed, installed models).

## Troubleshooting

| What you see | Meaning | Fix |
|---|---|---|
| Popup label says **Extractive fallback** | The model did not run, so you are not getting a real summary | Start Ollama, run `ollama pull llama3.2:3b`, then check `/health` |
| "Could not reach the local server" | The Node server is not running | Run `npm start` in `server/` |
| Very slow on long threads | Each chunk is a separate model call on local hardware | Use the `short` setting, a smaller model, or a lower `OLLAMA_NUM_CTX` |
| Summary is weak or misses details | Small local models have limits | Try a larger model such as `llama3.1:8b` |

## Testing

```bash
cd server
npm test
```

The tests cover the fallback summarizer (including the ticket-style input that caused the echo bug), chunking, and quoted-reply stripping. There is not yet an automated test of the model output itself.

## Limitations

- **Faithfulness is designed for, not guaranteed.** Small local models can still drop or distort details. Check summaries of important tickets against the source.
- **Page text is noisy.** The extension reads the page's visible text, which can include menus and signatures. Selecting the relevant text first gives better results.
- **Quoted-reply stripping is a heuristic.** If someone quoted a line on purpose with `>`, it is removed.
- **The fallback is English-oriented** and ranks sentences by word frequency. It is a safety net, not a summarizer.
- **Local only.** There is no authentication because the server is not meant to be exposed.

## Roadmap

- Automatic faithfulness check: flag any number or date in the summary that does not appear in the source
- A small evaluation set of realistic tickets and threads to compare models and prompts
- Streaming output so long summaries appear progressively
- Site-specific text extractors for common ticketing and mail tools

## Project structure

```text
SamuraiVVS-AI/
├── extension/
│   ├── manifest.json
│   ├── popup.html
│   ├── popup.css
│   ├── popup.js
│   └── icon/
├── server/
│   ├── package.json
│   ├── test.js
│   └── src/
│       ├── server.js
│       ├── summarizer.js
│       └── fallback.js
├── .gitignore
├── LICENSE
└── README.md
```

## License

MIT. Do not commit secrets or real customer data.
