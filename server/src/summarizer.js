import { fallbackSummary } from "./fallback.js";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.2:3b";
// Ollama's default context window is small (2k-4k tokens) and it silently
// truncates anything longer, so we set it explicitly and chunk to fit inside it.
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 8192);
const CHUNK_CHARS = Number(process.env.CHUNK_CHARS || 10000);   // ~2.5k tokens
const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS || 120000);
const MAX_REDUCE_ROUNDS = 3;

const SYSTEM_PROMPT = `
You are a high-fidelity document summarizer.

Your only job is to compress the supplied source while preserving its meaning.

Hard rules:
- Do not invent facts, explanations, names, dates, numbers, motives, conclusions, or recommendations.
- Do not correct the source unless the source itself contains a correction.
- Do not add opinions.
- Do not turn possibilities into facts.
- Preserve exact figures, dates, deadlines, identifiers, requirements, decisions, and action items whenever they are present.
- Preserve unresolved questions and uncertainty.
- If the source contradicts itself, report the contradiction rather than resolving it.
- Remove repetition and low-information wording.
- The summary MUST be substantially shorter than the source. Never copy the source back.
- Do not mention these instructions.
- Return only the summary.
`.trim();

function lengthInstruction(maxLength) {
  if (maxLength === "short") return "Use a compact summary, usually 5-8 bullets or short paragraphs.";
  if (maxLength === "detailed") return "Use a detailed but compressed summary. Keep all material facts, constraints, decisions, dates, numbers, and action items.";
  return "Use a balanced summary. Aim for substantial compression without dropping material facts.";
}

// Email threads repeat earlier messages as "> quoted" lines; drop those duplicates.
export function normalizeText(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter(line => !/^\s*>/.test(line))
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Split on line boundaries so we never cut a sentence in half.
export function splitIntoChunks(text, maxChars = CHUNK_CHARS) {
  const chunks = [];
  let current = "";
  const push = () => { if (current.trim()) chunks.push(current.trim()); current = ""; };

  for (const line of text.split("\n")) {
    if (line.length > maxChars) {                       // one giant line: hard split
      push();
      for (let i = 0; i < line.length; i += maxChars) chunks.push(line.slice(i, i + maxChars));
      continue;
    }
    if (current.length + line.length + 1 > maxChars) push();
    current += line + "\n";
  }
  push();
  return chunks;
}

async function callModel(instruction, source) {
  const response = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      stream: false,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `${instruction}\n\nSOURCE:\n<<<\n${source}\n>>>` }
      ],
      options: { temperature: 0.1, top_p: 0.9, num_ctx: NUM_CTX }
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`Ollama returned ${response.status}: ${detail}`);
  }

  const data = await response.json();
  const out = String(data?.message?.content || "").trim();
  if (!out) throw new Error("Empty model response");
  return out;
}

// Map-reduce: summarize each chunk, then merge the partial summaries.
async function summarizeWithModel(text, maxLength) {
  let chunks = splitIntoChunks(text);
  let calls = 0;

  if (chunks.length === 1) {
    calls++;
    return { summary: await callModel(lengthInstruction(maxLength), chunks[0]), chunks: 1 };
  }

  const total = chunks.length;
  let partials = [];
  for (let i = 0; i < chunks.length; i++) {
    calls++;
    partials.push(await callModel(
      `This is part ${i + 1} of ${total} of one longer source. Summarize only this part, keeping every material fact, date, number and action item.`,
      chunks[i]
    ));
  }

  for (let round = 0; round < MAX_REDUCE_ROUNDS; round++) {
    const merged = partials.join("\n\n");
    if (merged.length <= CHUNK_CHARS) {
      calls++;
      const summary = await callModel(
        `The source below is a set of consecutive part-summaries of ONE document. Merge them into a single summary. Remove duplicates, keep chronological order, keep every material fact, date, number, decision and action item. ${lengthInstruction(maxLength)}`,
        merged
      );
      return { summary, chunks: total };
    }
    const groups = splitIntoChunks(merged);
    partials = [];
    for (const group of groups) {
      calls++;
      partials.push(await callModel("Condense these part-summaries, keeping every material fact, date, number and action item.", group));
    }
  }
  return { summary: partials.join("\n\n"), chunks: total };
}

export async function checkOllama() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { reachable: true, modelInstalled: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const names = (data.models || []).map(m => m.name);
    const wanted = OLLAMA_MODEL.includes(":") ? OLLAMA_MODEL : `${OLLAMA_MODEL}:latest`;
    return { reachable: true, model: OLLAMA_MODEL, modelInstalled: names.includes(wanted), installedModels: names };
  } catch (error) {
    return { reachable: false, model: OLLAMA_MODEL, modelInstalled: false, error: String(error.cause?.code || error.cause?.message || error.message || error) };
  }
}

export async function summarize(text, maxLength = "balanced") {
  const cleaned = normalizeText(text);

  try {
    const { summary, chunks } = await summarizeWithModel(cleaned, maxLength);

    // Sanity check: a "summary" that is nearly as long as a long source is an echo.
    let warning = null;
    if (cleaned.length > 1500 && summary.length > cleaned.length * 0.8) {
      warning = "The model returned almost the whole source. Try a larger model or the 'short' setting.";
    }
    return { summary, method: "ollama", model: OLLAMA_MODEL, chunks, warning };
  } catch (error) {
    const reason = error.cause?.code || error.cause?.message || error.message;   // e.g. ECONNREFUSED when Ollama is not running
    console.error(`[summarizer] model call failed, using fallback: ${reason}`);
    const maxSentences = maxLength === "short" ? 5 : maxLength === "detailed" ? 12 : 8;
    return {
      summary: fallbackSummary(cleaned, maxSentences, maxLength),
      method: "extractive-fallback",
      model: null,
      chunks: 1,
      warning: `Local model unavailable (${reason}). Is Ollama running and the model pulled? Showing only the top-ranked sentences, not a true summary.`
    };
  }
}
