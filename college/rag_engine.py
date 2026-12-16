import os
import chromadb
from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv()

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()

_client = genai.Client(api_key=GEMINI_API_KEY) if GEMINI_API_KEY else genai.Client()

_chroma_client = chromadb.Client()
_collection = _chroma_client.get_or_create_collection(
    name="specific_course_guidelines",
    metadata={"hnsw:space": "cosine"},
)

SPECIFIC_GUIDELINES = [
    "Minimum attendance requirement is 75% across Batch 1 (10:30 AM), Batch 2 (12:00 PM), and Batch 3 (3:00 PM).",
    "Online attendance requires active camera or mic check-in during class.",
    "Week 1 Project is SQL Query Optimization. Submission is due every Friday.",
    "Week 2 Project is RAG Pipeline using ChromaDB and Python.",
    "Week 3 Project is Full-Stack App using FastAPI and Streamlit.",
    "Yesterday attendance is locked and read-only; only Today attendance can be updated.",
]

if _collection.count() == 0:
    _collection.add(
        documents=SPECIFIC_GUIDELINES,
        ids=[f"rule_{i}" for i in range(len(SPECIFIC_GUIDELINES))],
    )


def call_gemini(prompt: str) -> str:
    response = _client.models.generate_content(
        model=GEMINI_MODEL,
        contents=prompt,
        config=types.GenerateContentConfig(temperature=0.0),
    )
    return (response.text or "").strip()


def ask_strict_rag_if_matched(question: str, threshold: float = 0.52) -> str | None:
    res = _collection.query(query_texts=[question], n_results=2)
    distances = res.get("distances", [[]])[0]
    docs = res.get("documents", [[]])[0]

    if not distances or not docs:
        return None

    best_similarity = 1.0 - float(distances[0])
    if best_similarity < threshold:
        return None

    context_block = "\n".join(f"- {d}" for d in docs)
    prompt = f"""
You are a strict Course & Project Guidelines Assistant.
Answer ONLY from the Context below. Do NOT use outside knowledge, Google Search, or assumptions.
If the answer is not explicitly in the Context, say: "Intha guideline ennoda records-la illai."

Context:
{context_block}

Question: {question}
"""
    return call_gemini(prompt)
