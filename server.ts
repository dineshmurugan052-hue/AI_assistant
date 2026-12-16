import "dotenv/config";
import path from "path";
import express from "express";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import {
  AttendanceStatus,
  Batch,
  Student,
  addBatch,
  addStudent,
  deleteStudent,
  formatDateISO,
  generateNextStudentCode,
  getAttendanceReport,
  getBatchStudents,
  getBatches,
  getDailyAttendanceGrid,
  getDatewiseAttendanceLogs,
  getProjectReport,
  getWeeklyProjectsGrid,
  saveAttendanceForDate,
  saveTodayAttendance,
  saveWeeklyProjects,
  updateBatch,
  updateStudentName,
} from "./server/store.ts";
import { askStrictRagIfMatched, audioAi, callGemini } from "./server/ragEngine.ts";

const app = express();
const PORT = 3000;
const upload = multer({ storage: multer.memoryStorage() });

app.use(express.json({ limit: "10mb" }));

// --- Helper functions ported from backend.py ---

function cleanJsonResponse(rawText: string): any {
  const cleaned = (rawText || "").replace(/```json|```/g, "").trim();
  return JSON.parse(cleaned);
}

function resolveTargetBatchId(
  defaultBatchId: number,
  queryText: string,
  batchesList: Batch[]
): number {
  const qLower = queryText.toLowerCase();
  const m = qLower.match(/batch\s*(\d+)/);
  if (m) {
    const bNum = parseInt(m[1], 10);
    const found = batchesList.find(
      (b) => b.batch_id === bNum || b.batch_name.toLowerCase().includes(`batch ${bNum}`)
    );
    if (found) return found.batch_id;
  }
  for (const b of batchesList) {
    if (qLower.includes(b.batch_name.toLowerCase())) {
      return b.batch_id;
    }
  }
  return defaultBatchId;
}

function matchStudentsInList(
  studentsList: Student[],
  text: string
): { matched: Student[]; ambiguityMsg: string | null } {
  const qLower = text.toLowerCase();
  const qTokens = (qLower.match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 2);

  const exactCode = studentsList.filter((s) =>
    qTokens.includes(s.student_code.toLowerCase())
  );
  if (exactCode.length > 0) {
    return { matched: exactCode, ambiguityMsg: null };
  }

  const matchedByToken = new Map<string, Student>();
  for (const tok of qTokens) {
    const hits: Student[] = [];
    for (const s of studentsList) {
      const sName = s.student_name.toLowerCase();
      const nameParts = (sName.match(/[a-z0-9]+/g) || []).filter((p) => p.length >= 2);
      if (nameParts.includes(tok) || (tok.length >= 3 && sName.includes(tok))) {
        hits.push(s);
      }
    }
    if (hits.length > 0) {
      const distinctNames = new Set(hits.map((h) => h.student_name.toLowerCase()));
      if (hits.length > 1 && distinctNames.size === 1) {
        const choices = hits
          .map((h) => `${h.student_name} (${h.student_code})`)
          .join(", ");
        return {
          matched: [],
          ambiguityMsg: `Intha batch-la ore name-la multiple students irukkanga (${choices}). Exact Student ID solli confirm pannunga.`,
        };
      }
      for (const h of hits) {
        matchedByToken.set(h.student_code, h);
      }
    }
  }

  return { matched: Array.from(matchedByToken.values()), ambiguityMsg: null };
}

function findStudentsStrict(
  batchId: number,
  queryText: string,
  history?: Array<{ role: string; content: string }>
): { matched: Student[]; ambiguityMsg: string | null } {
  const qLower = queryText.toLowerCase();
  const batchStudents = getBatchStudents(batchId);

  if (["all students", "ella students", "every student"].some((w) => qLower.includes(w))) {
    return { matched: batchStudents, ambiguityMsg: null };
  }

  const first = matchStudentsInList(batchStudents, queryText);
  if (first.ambiguityMsg) return { matched: [], ambiguityMsg: first.ambiguityMsg };
  if (first.matched.length > 0) return { matched: first.matched, ambiguityMsg: null };

  const pronounTriggers = [
    "avanga",
    "rendu perum",
    "both",
    "them",
    "they",
    "he",
    "she",
    "his",
    "her",
  ];
  if (history && pronounTriggers.some((p) => qLower.includes(p))) {
    for (const msg of [...history.slice(-4)].reverse()) {
      const prevText = msg.content || "";
      const prev = matchStudentsInList(batchStudents, prevText);
      if (prev.ambiguityMsg) return { matched: [], ambiguityMsg: prev.ambiguityMsg };
      if (prev.matched.length > 0) return { matched: prev.matched, ambiguityMsg: null };
    }
  }

  return { matched: [], ambiguityMsg: null };
}

function detectNavigation(qLower: string): string | null {
  const navTriggers = [
    "open",
    "go to",
    "goto",
    "show",
    "switch",
    "navigate",
    "page",
    "tab",
    "ponga",
    "kaattu",
  ];
  if (!navTriggers.some((t) => qLower.includes(t))) {
    return null;
  }
  if (qLower.includes("attendance report")) return "Attendance Report";
  if (qLower.includes("project report")) return "Project Report";
  if (
    qLower.includes("project") &&
    ["page", "tab", "open", "go to"].some((w) => qLower.includes(w))
  ) {
    return "Projects";
  }
  if (qLower.includes("attendance")) return "Attendance";
  if (
    qLower.includes("update") &&
    ["page", "tab", "open", "go to"].some((w) => qLower.includes(w))
  ) {
    return "Updates";
  }
  return null;
}

// --- API Routes ---

app.post("/api/transcribe", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "No audio file uploaded" });
      return;
    }
    const base64Audio = req.file.buffer.toString("base64");
    const mimeType = req.file.mimetype || "audio/wav";
    const prompt =
      "Transcribe this spoken command accurately into text. " +
      "The speaker may speak in English or Tanglish (Tamil words written in English letters like 'batch 1 la Ram add pannu', 'open project page'). " +
      "Return ONLY the transcribed text, nothing else.";

    const interaction = await audioAi.interactions.create({
      model: "gemini-3.5-transcribe",
      input: [
        {
          type: "audio",
          data: base64Audio,
          mime_type: mimeType,
        },
        {
          type: "text",
          text: prompt,
        },
      ],
      store: false,
    });

    const transcript = (interaction.output_text || "").trim();
    res.json({ text: transcript });
  } catch (err: any) {
    console.error("Audio transcription error:", err);
    res.status(500).json({ error: `Audio transcription error: ${err?.message || err}` });
  }
});

app.post("/api/tts", async (req, res) => {
  try {
    const rawText = String(req.body?.text || "");
    const cleanText = rawText.replace(/[*#`]/g, "").trim();
    if (!cleanText) {
      res.status(400).json({ error: "No text provided" });
      return;
    }

    const interaction = await audioAi.interactions.create({
      model: "gemini-3.8-flash-lite-tts",
      input: [
        {
          type: "text",
          text: cleanText,
          annotations: [
            {
              type: "speech_metadata",
              style: "Clear, helpful assistant",
            },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: {
        speech_config: [
          {
            language: "en-US",
            voice: "Kore",
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(500).json({ error: "No audio generated" });
      return;
    }

    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || "audio/wav",
    });
  } catch (err: any) {
    console.error("TTS error:", err);
    res.status(500).json({ error: `TTS error: ${err?.message || err}` });
  }
});

app.get("/api/batches", (_req, res) => {
  res.json(getBatches());
});

app.post("/api/batches", (req, res) => {
  const { batch_name, timing } = req.body || {};
  if (!batch_name || !timing) {
    res.status(400).json({ error: "batch_name and timing are required" });
    return;
  }
  const newId = addBatch(String(batch_name).trim(), String(timing).trim());
  res.json({ status: "ok", batch_id: newId });
});

app.put("/api/batches/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  const { batch_name, timing } = req.body || {};
  if (!batch_name || !timing) {
    res.status(400).json({ error: "batch_name and timing are required" });
    return;
  }
  updateBatch(batchId, String(batch_name).trim(), String(timing).trim());
  res.json({ status: "ok" });
});

app.post("/api/students", (req, res) => {
  const { student_code, student_name, batch_id } = req.body || {};
  if (!student_code || !student_name || !batch_id) {
    res.status(400).json({ error: "student_code, student_name, and batch_id are required" });
    return;
  }
  addStudent(String(student_code).trim(), String(student_name).trim(), Number(batch_id));
  res.json({ status: "ok" });
});

app.delete("/api/students/:studentCode", (req, res) => {
  deleteStudent(req.params.studentCode);
  res.json({ status: "ok" });
});

app.get("/api/attendance/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getDailyAttendanceGrid(batchId));
});

app.post("/api/attendance/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
  saveTodayAttendance(batchId, updates);
  res.json({ status: "ok" });
});

app.get("/api/projects/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getWeeklyProjectsGrid(batchId));
});

app.post("/api/projects/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
  saveWeeklyProjects(batchId, updates);
  res.json({ status: "ok" });
});

app.get("/api/reports/attendance/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getAttendanceReport(batchId));
});

app.get("/api/reports/projects/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getProjectReport(batchId));
});

app.post("/api/chat", async (req, res) => {
  try {
    const batchId = Number(req.body?.batch_id || 1);
    const qRaw = String(req.body?.question || "").trim();
    const history: Array<{ role: string; content: string }> = Array.isArray(req.body?.history)
      ? req.body.history
      : [];

    if (!qRaw) {
      res.status(400).json({ error: "Question is required" });
      return;
    }

    const qLower = qRaw.toLowerCase();
    const batchesList = getBatches();
    const batchMapStr = batchesList
      .map((b) => `${b.batch_id}: ${b.batch_name} (${b.timing})`)
      .join(", ");
    const effectiveBatchId = resolveTargetBatchId(batchId, qRaw, batchesList);
    const effectiveBatchObj = batchesList.find((b) => b.batch_id === effectiveBatchId);
    const effectiveBatchLabel = effectiveBatchObj
      ? `${effectiveBatchObj.batch_name} (${effectiveBatchObj.timing})`
      : `Batch ${effectiveBatchId}`;

    // 0A. Navigation / Open Page via Voice or Chat
    const targetPage = detectNavigation(qLower);
    if (targetPage) {
      res.json({
        answer: `Opening ${targetPage} page.`,
        navigate_to: targetPage,
      });
      return;
    }

    // 0B. Switch Batch via Voice or Chat
    if (
      ["open batch", "switch batch", "switch to batch", "select batch", "go to batch"].some((k) =>
        qLower.includes(k)
      )
    ) {
      const m = qLower.match(/batch\s*(\d+)/);
      if (m) {
        const bNum = parseInt(m[1], 10);
        const foundB = batchesList.find(
          (b) => b.batch_id === bNum || b.batch_name.toLowerCase().includes(`batch ${bNum}`)
        );
        if (foundB) {
          res.json({
            answer: `Switched to ${foundB.batch_name} (${foundB.timing}).`,
            switch_batch_id: foundB.batch_id,
          });
          return;
        }
      }
    }

    // 0C. Translate / Repeat previous assistant message
    if (
      [
        "say in english",
        "in english",
        "english la sollu",
        "translate to english",
        "repeat",
      ].some((k) => qLower.includes(k))
    ) {
      const lastAssistant = [...history]
        .reverse()
        .find((m) => m.role === "assistant")?.content;
      if (lastAssistant) {
        const trPrompt = `
Rewrite this exact message clearly in simple natural English without adding any new facts:
"${lastAssistant}"
`;
        const translated = await callGemini(trPrompt);
        res.json({ answer: translated });
        return;
      }
    }

    // A1. Explicit Batch Create ONLY when user asks to create/add a batch
    const isExplicitBatchCreate =
      (qLower.includes("new batch") ||
        /\b(add|create)\s+(a\s+)?batch\b/.test(qLower) ||
        (qLower.includes("batch") &&
          (qLower.includes("timing") || qLower.includes("time")) &&
          qLower.includes("add"))) &&
      !qLower.includes("student") &&
      !qLower.includes("attendace") &&
      !qLower.includes("attendance");

    if (isExplicitBatchCreate) {
      const bPrompt = `
Extract new batch name and timing from: "${qRaw}"
Return ONLY JSON: {"batch_name": "Batch 4", "timing": "5:00 PM"}
If missing timing, use "TBD".
`;
      const parsed = cleanJsonResponse(await callGemini(bPrompt, { json: true }));
      const bName = String(parsed?.batch_name || "").trim();
      const bTime = String(parsed?.timing || "TBD").trim();
      if (bName) {
        const newId = addBatch(bName, bTime);
        res.json({
          answer: `Created ${bName} (${bTime}, ID: ${newId}) in database.`,
          navigate_to: "Updates",
        });
        return;
      }
    }

    // A2. Student Add via Chat
    const isStudentAdd =
      ["add", "create", "ser", "add pan", "add panu", "add pananum"].some((k) =>
        qLower.includes(k)
      ) &&
      !["timing", "time", "rename", "edit", "delete", "remove"].some((k) =>
        qLower.includes(k)
      );

    if (isStudentAdd) {
      const extractPrompt = `
The user wants to ADD one or more students to a batch.
Available batches: ${batchMapStr}
Default batch_id if not specified: ${batchId}

Extract ONLY the person name(s) being added as students (ignore words like "batch", "student", "attendance", "attendace", "add", "la", "ni", "nu", "oru", "pannu", "pananum").
Return ONLY valid JSON: {"student_names": ["Raji", "Tammim"], "batch_id": 1}

Request: ${qRaw}
`;
      const parsed = cleanJsonResponse(await callGemini(extractPrompt, { json: true }));
      let namesRaw = parsed?.student_names || [];
      if (typeof namesRaw === "string") namesRaw = [namesRaw];
      const cleanNames = Array.isArray(namesRaw)
        ? namesRaw.filter((n): n is string => typeof n === "string" && n.trim().length > 0).map((n) => n.trim())
        : [];
      const targetBatchId = Number(parsed?.batch_id || effectiveBatchId);

      if (cleanNames.length > 0) {
        const addedList: string[] = [];
        cleanNames.forEach((sNm, idx) => {
          const newCode = generateNextStudentCode(idx);
          addStudent(newCode, sNm, targetBatchId);
          addedList.push(`${sNm} (${newCode})`);
        });
        const bObj = batchesList.find((b) => b.batch_id === targetBatchId);
        const bLabel = bObj ? `${bObj.batch_name} (${bObj.timing})` : `Batch ${targetBatchId}`;
        res.json({
          answer: `Added ${addedList.join(", ")} to ${bLabel}.`,
          switch_batch_id: targetBatchId,
        });
        return;
      }
    }

    // A3. Batch Edit via Chat
    if (
      qLower.includes("batch") &&
      ["timing", "time", "rename", "edit", "maathu", "change"].some((k) =>
        qLower.includes(k)
      )
    ) {
      const ePrompt = `
Given batches: ${batchMapStr}
Current selected batch_id: ${effectiveBatchId}
Extract which batch_id to edit, new batch_name (if renaming, else null), and new timing (if changing time, else null).
Request: "${qRaw}"
Return ONLY JSON: {"batch_id": 1, "batch_name": null, "timing": "11:00 AM"}
`;
      const parsed = cleanJsonResponse(await callGemini(ePrompt, { json: true }));
      const targetBId = Number(parsed?.batch_id || effectiveBatchId);
      const currentB = batchesList.find((b) => b.batch_id === targetBId);
      if (currentB) {
        const newBName = String(parsed?.batch_name || currentB.batch_name).trim();
        const newBTime = String(parsed?.timing || currentB.timing).trim();
        updateBatch(targetBId, newBName, newBTime);
        res.json({ answer: `Updated ${newBName} (${newBTime}).` });
        return;
      }
    }

    // B. Student Delete / Rename via Chat
    if (
      ["delete", "remove", "del", "thookku", "neekku"].some((k) => qLower.includes(k))
    ) {
      const { matched, ambiguityMsg } = findStudentsStrict(
        effectiveBatchId,
        qRaw,
        history
      );
      if (ambiguityMsg) {
        res.json({ answer: ambiguityMsg });
        return;
      }
      if (matched.length > 0) {
        const deletedNames = matched.map((st) => {
          deleteStudent(st.student_code);
          return `${st.student_name} (${st.student_code})`;
        });
        res.json({
          answer: `Deleted student from ${effectiveBatchLabel}: ${deletedNames.join(", ")}.`,
        });
        return;
      }
      res.json({ answer: `Intha student ${effectiveBatchLabel}-la illai.` });
      return;
    }

    if (
      qLower.includes("name") &&
      ["change", "update", "edit", "maathu", "rename"].some((k) => qLower.includes(k))
    ) {
      const { matched, ambiguityMsg } = findStudentsStrict(
        effectiveBatchId,
        qRaw,
        history
      );
      if (ambiguityMsg) {
        res.json({ answer: ambiguityMsg });
        return;
      }
      if (matched.length > 0) {
        const nPrompt = `
Current student name: "${matched[0].student_name}"
Extract the new name from request: "${qRaw}"
Return ONLY JSON: {"new_name": "Updated Name"}
`;
        const parsed = cleanJsonResponse(await callGemini(nPrompt, { json: true }));
        const newNm = String(parsed?.new_name || "").trim();
        if (newNm) {
          updateStudentName(matched[0].student_code, newNm);
          res.json({
            answer: `Updated student ${matched[0].student_code} in ${effectiveBatchLabel} name to ${newNm}.`,
          });
          return;
        }
      }
    }

    // C. Update Weekly Projects or Attendance via Chat (Strict Batch Only)
    const isProjectAction =
      (qLower.includes("project") || qLower.includes("week")) &&
      [
        "update",
        "mark",
        "change",
        "set",
        "maathu",
        "pannu",
        "pannittan",
        "completed",
        "complete",
        "comple",
        "progress",
        "pending",
        "two",
        "2",
        "three",
        "3",
        "all",
      ].some((k) => qLower.includes(k));

    const isAttendanceAction =
      ["present", "persent", "online", "absent", "absnt", "abset", "attend", "podu"].some(
        (k) => qLower.includes(k)
      ) &&
      ![
        "when",
        "date",
        "why",
        "ethana",
        "how many",
        "who",
        "yaaru",
        "percentage",
        "percent",
        "report",
        "show",
      ].some((k) => qLower.includes(k));

    if (isProjectAction) {
      const { matched: targets, ambiguityMsg } = findStudentsStrict(
        effectiveBatchId,
        qRaw,
        history
      );
      if (ambiguityMsg) {
        res.json({ answer: ambiguityMsg });
        return;
      }
      if (targets.length === 0) {
        res.json({
          answer: `Student ${effectiveBatchLabel}-la kidaikkala. Batch name/ID or Student ID specify pannunga.`,
        });
        return;
      }

      const projExtractPrompt = `
Determine which weekly projects should be updated based on this message: "${qRaw}"
Valid week keys:
- "Week 1 (SQL Opt.)"
- "Week 2 (RAG Pipeline)"
- "Week 3 (Gemini App)"
Valid status values: "Completed", "In Progress", "Not Started".

Rules:
- "two project" / "2 projects" completed -> mark "Week 1 (SQL Opt.)" and "Week 2 (RAG Pipeline)" as "Completed".
- "three project" / "all projects" completed -> mark all 3 as "Completed".
- Specific week mentioned (e.g., "week 2 mattum complete", "3rd week") -> update that week with requested status.

Return ONLY valid JSON:
{"Week 1 (SQL Opt.)": "Completed"}
`;
      const weekUpdates = cleanJsonResponse(
        await callGemini(projExtractPrompt, { json: true })
      );
      if (weekUpdates && typeof weekUpdates === "object" && !Array.isArray(weekUpdates)) {
        const payloadList = targets.map((st) => ({
          student_code: st.student_code,
          ...weekUpdates,
        }));
        saveWeeklyProjects(effectiveBatchId, payloadList);
        const namesStr = targets
          .map((s) => `${s.student_name} (${s.student_code})`)
          .join(", ");
        const summary = Object.entries(weekUpdates)
          .map(([k, v]) => `${k}: ${v}`)
          .join(", ");
        res.json({
          answer: `Updated projects in ${effectiveBatchLabel} for ${namesStr} -> ${summary}.`,
        });
        return;
      }
    }

    if (isAttendanceAction) {
      const { matched: targets, ambiguityMsg } = findStudentsStrict(
        effectiveBatchId,
        qRaw,
        history
      );
      if (ambiguityMsg) {
        res.json({ answer: ambiguityMsg });
        return;
      }
      if (targets.length === 0) {
        res.json({
          answer: `Student ${effectiveBatchLabel}-la kidaikkala. Batch name/ID or Student ID specify pannunga.`,
        });
        return;
      }

      let attStatus: AttendanceStatus = "Present";
      if (qLower.includes("online")) {
        attStatus = "Online";
      } else if (["absent", "absnt", "abset", "leave"].some((w) => qLower.includes(w))) {
        attStatus = "Absent";
      }

      const targetDateObj = new Date();
      if (qLower.includes("yesterday")) {
        targetDateObj.setDate(targetDateObj.getDate() - 1);
      } else if (
        ["tomorrow", "tomorry", "tommorow", "tomorow"].some((w) => qLower.includes(w))
      ) {
        targetDateObj.setDate(targetDateObj.getDate() + 1);
      }
      const targetDt = formatDateISO(targetDateObj);

      const codes = targets.map((s) => s.student_code);
      saveAttendanceForDate(effectiveBatchId, targetDt, codes, attStatus);
      const namesStr = targets
        .map((s) => `${s.student_name} (${s.student_code})`)
        .join(", ");
      res.json({
        answer: `Updated attendance in ${effectiveBatchLabel} for ${namesStr} on ${targetDt} to ${attStatus}.`,
      });
      return;
    }

    // D. Strict RAG for Course / Project Guidelines
    const guidelineKeywords = [
      "rule",
      "policy",
      "guideline",
      "minimum",
      "deadline",
      "friday",
      "camera",
      "mic",
      "locked",
    ];
    if (guidelineKeywords.some((k) => qLower.includes(k))) {
      const ragAnswer = await askStrictRagIfMatched(qRaw);
      if (ragAnswer) {
        res.json({ answer: ragAnswer });
        return;
      }
    }

    // E. Read Attendance & Project Records (Strict Batch Only)
    const attRows = getAttendanceReport(effectiveBatchId);
    const projRows = getProjectReport(effectiveBatchId);
    const dailyData = getDailyAttendanceGrid(effectiveBatchId);
    const dateLogs = getDatewiseAttendanceLogs(effectiveBatchId);

    const queryTokens = (qLower.match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 3);
    const matchedStudent = attRows.some((r) =>
      queryTokens.some(
        (tok) =>
          r.student_name.toLowerCase().includes(tok) ||
          r.student_code.toLowerCase().includes(tok)
      )
    );

    const dbKeywords = [
      "present",
      "persent",
      "absent",
      "absnt",
      "abset",
      "leave",
      "online",
      "attendance",
      "attendence",
      "project",
      "week",
      "mudich",
      "mudikkala",
      "pending",
      "completed",
      "comple",
      "batch",
      "student",
      "percent",
      "percentage",
      "today",
      "yesterday",
      "tomorrow",
      "when",
      "date",
      "why",
      "status",
      "report",
      "list",
      "yaaru",
      "ethana",
      "he",
      "she",
      "avanga",
    ];

    if (!(matchedStudent || dbKeywords.some((k) => qLower.includes(k)))) {
      res.json({
        answer:
          "Sorry, naan Batch Attendance, Student Project records, and Course Guidelines pathi mattum dhaan answer pannuven.",
      });
      return;
    }

    const todayRows = dailyData.rows || [];
    const presentToday = todayRows
      .filter((r) => r.today_status === "Present")
      .map((r) => `${r.student_name} (${r.student_code})`);
    const onlineToday = todayRows
      .filter((r) => r.today_status === "Online")
      .map((r) => `${r.student_name} (${r.student_code})`);
    const absentToday = todayRows
      .filter((r) => r.today_status === "Absent")
      .map((r) => `${r.student_name} (${r.student_code})`);

    let factsText = `Batch: ${effectiveBatchLabel}\n`;
    factsText += `Today (${dailyData.today_date}) Present: ${presentToday.length ? presentToday.join(", ") : "None"}\n`;
    factsText += `Today (${dailyData.today_date}) Online: ${onlineToday.length ? onlineToday.join(", ") : "None"}\n`;
    factsText += `Today (${dailyData.today_date}) Absent: ${absentToday.length ? absentToday.join(", ") : "None"}\n\n`;
    factsText += "Attendance Summary & Exact Date-Wise Records:\n";
    for (const r of attRows) {
      const code = r.student_code;
      const historyStr = (dateLogs[code] || []).join(", ") || "No dated entries";
      factsText += `- ${r.student_name} (${code}): Present=${r.present_count}, Online=${r.online_count}, Absent=${r.absent_count}, Total=${r.total_days}, Attendance%=${r.attendance_pct}% | Dates: [${historyStr}]\n`;
    }

    factsText += "\nWeekly Project Records:\n";
    for (const p of projRows) {
      factsText += `- ${p.student_name} (${p.student_code}): Week1=${p["Week 1"]}, Week2=${p["Week 2"]}, Week3=${p["Week 3"]}, Completed=${p.completed_count} (${p.completion_pct}%)\n`;
    }

    let recentChat = "";
    if (history.length > 0) {
      const recentItems = history.slice(-4);
      recentChat =
        "\nRecent Conversation Context:\n" +
        recentItems.map((m) => `${m.role || "user"}: ${m.content || ""}`).join("\n");
    }

    const prompt = `
You are a strict Batch & Student Attendance Assistant.
Answer ONLY using the database facts below for ${effectiveBatchLabel}. Do NOT use outside knowledge, Google Search, or assumptions.
Keep the response clear, concise, and natural to read aloud. Do not use markdown asterisks.
When a student is marked Absent, you may naturally refer to it as "leave pottaru" / Absent.
Use Recent Conversation Context only to resolve pronouns like "he", "she", "his", or "avanga".
If the user asks for exact absent/present/online dates, check the "Dates: [...]" list for that student.
If a student or detail is not in the facts below, say: "Intha record database-la illai."

${factsText}
${recentChat}

Question: ${qRaw}
`;

    const answer = await callGemini(prompt);
    res.json({ answer });
  } catch (err: any) {
    console.error("Chat error:", err);
    res.status(500).json({ error: `Gemini LLM error: ${err?.message || err}` });
  }
});

// --- Vite / Static Serving ---

async function startServer() {
  const isProd = process.env.NODE_ENV === "production";

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
