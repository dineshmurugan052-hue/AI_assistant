import { GoogleGenAI } from "@google/genai";

export const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-4-hydrogen").trim();

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

// Audio transcription and TTS require v1beta
export const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

export const SPECIFIC_GUIDELINES = [
  "Minimum attendance requirement is 75% across Batch 1 (10:30 AM), Batch 2 (12:00 PM), and Batch 3 (3:00 PM).",
  "Online attendance requires active camera or mic check-in during class.",
  "Week 1 Project is SQL Query Optimization. Submission is due every Friday.",
  "Week 2 Project is RAG Pipeline using ChromaDB and Python.",
  "Week 3 Project is Full-Stack App using FastAPI and Streamlit.",
  "Yesterday attendance is locked and read-only; only Today attendance can be updated.",
];

export async function callGemini(
  prompt: string,
  options?: { json?: boolean }
): Promise<string> {
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    input: prompt,
    store: false,
    ...(options?.json
      ? {
          response_format: {
            type: "text",
            mime_type: "application/json",
          },
        }
      : {}),
  });
  return (interaction.output_text || "").trim();
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function computeCosineSimilarity(query: string, doc: string): number {
  const qTokens = tokenize(query);
  const dTokens = tokenize(doc);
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

  // Boost when multiple query keywords match substrings in the guideline
  const docLower = doc.toLowerCase();
  const overlapCount = qTokens.filter((t) => docLower.includes(t)).length;
  const keywordBoost = overlapCount > 0 ? Math.min(0.45, overlapCount * 0.15) : 0;

  return Math.min(1, cosine + keywordBoost);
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
You are a strict Course & Project Guidelines Assistant.
Answer ONLY from the Context below. Do NOT use outside knowledge, Google Search, or assumptions.
If the answer is not explicitly in the Context, say: "Intha guideline ennoda records-la illai."

Context:
${contextBlock}

Question: ${question}
`;
  return callGemini(prompt);
}
