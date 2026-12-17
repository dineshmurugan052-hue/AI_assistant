import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

export interface RagKeywordDoc {
  id: string;
  entity_type: "attendance" | "project" | "task" | "student" | "guideline";
  entity_id: string;
  batch_id: number;
  title: string;
  content: string;
  keywords: string[];
}

const DEPRECATED_MODELS = new Set([
  "gemini-1.5-flash",
  "gemini-1.5-pro",
  "gemini-pro",
  "gemini-2.0-flash",
  "gemini-2.0-pro",
  "gemini-2.0-flash-thinking",
]);

function resolveGeminiModel(): string {
  const raw = (process.env.GEMINI_MODEL || "")
    .trim()
    .replace(/^models\//i, "");
  if (
    !raw ||
    raw.startsWith("AQ.") ||
    raw.startsWith("AIza") ||
    DEPRECATED_MODELS.has(raw.toLowerCase()) ||
    !/^gemini-[0-9][a-z0-9.-]*$/i.test(raw)
  ) {
    return "gemini-4-hydrogen";
  }
  return raw;
}

export const GEMINI_MODEL = resolveGeminiModel();

export class GeminiKeyError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "GeminiKeyError";
    this.statusCode = statusCode;
  }
}

let cachedApiKey = "";
let cachedAi: GoogleGenAI | null = null;
let cachedAudioAi: GoogleGenAI | null = null;

function requireApiKey(): string {
  const key = (
    process.env.GEMINI_API_KEY ||
    process.env.Gemini_API_Key_AI ||
    process.env.Gemini_API_Key_2 ||
    process.env.GEMINI_API_KEY_2 ||
    ""
  ).trim();
  if (!key) {
    throw new GeminiKeyError(
      "Gemini API key is not configured. Please add GEMINI_API_KEY (or Gemini_API_Key_AI) in Settings > Secrets.",
      400
    );
  }
  return key;
}

export function getAi(): GoogleGenAI {
  const key = requireApiKey();
  if (!cachedAi || key !== cachedApiKey) {
    cachedApiKey = key;
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedAudioAi = new GoogleGenAI({
      apiKey: key,
      apiVersion: "v1beta",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedAi;
}

export function getAudioAi(): GoogleGenAI {
  getAi();
  return cachedAudioAi!;
}

export const SPECIFIC_GUIDELINES = [
  "Minimum attendance requirement is 75% across Batch 1 (10:30 AM), Batch 2 (12:00 PM), and Batch 3 (3:00 PM).",
  "Online attendance requires active camera or mic check-in during class.",
  "Week 1 Project is SQL Query Optimization. Submission is due every Friday.",
  "Week 2 Project is RAG Pipeline using ChromaDB and Python.",
  "Week 3 Project is Full-Stack App using FastAPI and Streamlit.",
  "Yesterday attendance is locked and read-only; only Today attendance can be updated.",
];

export interface GeminiCallOptions {
  json?: boolean;
  schema?: Record<string, unknown>;
  systemInstruction?: string;
}

export async function callGemini(
  prompt: string,
  options?: GeminiCallOptions
): Promise<string> {
  const ai = getAi();
  const responseFormat = options?.json
    ? {
        type: "text" as const,
        mime_type: "application/json",
        ...(options.schema ? { schema: options.schema } : {}),
      }
    : undefined;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        input: prompt,
        store: false,
        ...(options?.systemInstruction
          ? { system_instruction: options.systemInstruction }
          : {}),
        ...(responseFormat ? { response_format: responseFormat } : {}),
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error("Gemini request timed out")),
          8000
        );
      }),
    ]);
    return (interaction.output_text || "").trim();
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "all",
  "you",
  "your",
  "our",
  "their",
  "will",
  "can",
  "use",
  "using",
  "what",
  "who",
  "which",
  "when",
  "where",
  "how",
]);

export function buildKeywordsList(text: string, extras: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const extra of extras) {
    const clean = extra.trim().toLowerCase().slice(0, 60);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= 22) return out;
    }
  }

  for (const tok of tokenizeText(text)) {
    if (!STOP_WORDS.has(tok) && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
      if (out.length >= 22) break;
    }
  }

  if (out.length === 0) {
    out.push("record");
  }
  return out;
}

export function computeCosineSimilarity(query: string, doc: string): number {
  const qTokens = tokenizeText(query);
  const dTokens = tokenizeText(doc);
  if (qTokens.length === 0 || dTokens.length === 0) return 0;

  const qFreq = new Map<string, number>();
  const dFreq = new Map<string, number>();
  for (const t of qTokens) qFreq.set(t, (qFreq.get(t) || 0) + 1);
  for (const t of dTokens) dFreq.set(t, (dFreq.get(t) || 0) + 1);

  let dot = 0;
  let qMag = 0;
  let dMag = 0;
  for (const [term, val] of qFreq.entries()) {
    qMag += val * val;
    if (dFreq.has(term)) {
      dot += val * (dFreq.get(term) || 0);
    }
  }
  for (const val of dFreq.values()) {
    dMag += val * val;
  }

  const cosine = qMag > 0 && dMag > 0 ? dot / (Math.sqrt(qMag) * Math.sqrt(dMag)) : 0;

  const docLower = doc.toLowerCase();
  const overlapCount = qTokens.filter((t) => docLower.includes(t)).length;
  const keywordBoost = overlapCount > 0 ? Math.min(0.45, overlapCount * 0.15) : 0;

  return Math.min(1, cosine + keywordBoost);
}

export function retrieveRelevantRagEntries(
  query: string,
  entries: RagKeywordDoc[],
  batchId?: number,
  topK = 8
): Array<RagKeywordDoc & { score: number }> {
  const qTokens = tokenizeText(query);
  const scored = entries.map((entry) => {
    const combinedText = `${entry.title} ${entry.content} ${entry.keywords.join(" ")}`;
    let score = computeCosineSimilarity(query, combinedText);
    const kwHits = qTokens.filter((tok) =>
      entry.keywords.some((kw) => kw.includes(tok) || tok.includes(kw))
    ).length;
    if (kwHits > 0) {
      score = Math.min(1, score + Math.min(0.3, kwHits * 0.1));
    }
    if (batchId !== undefined && (entry.batch_id === batchId || entry.batch_id === 0)) {
      score = Math.min(1, score + 0.08);
    }
    return { ...entry, score };
  });

  return scored
    .filter((s) => s.score >= 0.18)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export async function askStrictRagIfMatched(
  question: string,
  threshold = 0.25
): Promise<string | null> {
  const scored = SPECIFIC_GUIDELINES.map((doc) => ({
    doc,
    score: computeCosineSimilarity(question, doc),
  })).sort((a, b) => b.score - a.score);

  if (scored.length === 0 || scored[0].score < threshold) {
    return null;
  }

  const topDocs = scored.slice(0, 2).map((s) => s.doc);
  const contextBlock = topDocs.map((d) => `- ${d}`).join("\n");

  const prompt = `
Context:
${contextBlock}

Question: ${question}
`;

  try {
    const res = await callGemini(prompt, {
      systemInstruction:
        'You are a strict Course & Project Guidelines Assistant. Answer ONLY from the Context provided. Do NOT use outside knowledge, Google Search, or assumptions. If the answer is not explicitly in the Context, say: "Intha guideline ennoda records-la illai."',
    });
    return res || topDocs.join(" ");
  } catch {
    return topDocs.join(" ");
  }
}
