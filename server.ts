import "dotenv/config";
import fs from "fs";
import path from "path";
import express from "express";
import multer from "multer";
import {
  type AttendanceStatus,
  type Batch,
  type Student,
  type TaskCompletionStatus,
  addBatch,
  addProjectWeek,
  addStudent,
  createDailyTask,
  deleteDailyTask,
  deleteStudent,
  exportWorkspaceSnapshot,
  formatDateISO,
  generateNextStudentCode,
  getAllRagKeywordEntries,
  getAllStudentsWithAttendance,
  getAttendanceReport,
  getBatchDailyTasks,
  getBatchStudents,
  getBatches,
  getDailyAttendanceGrid,
  getDashboardSummary,
  getDatewiseAttendanceLogs,
  getProjectReport,
  getStudentDetail,
  getTasksGrid,
  getWeeklyProjectsGrid,
  importWorkspaceSnapshot,
  saveAttendanceForDate,
  saveTaskCompletions,
  saveTodayAttendance,
  saveWeeklyProjects,
  setSingleTaskCompletionForStudents,
  updateBatch,
  updateDailyTask,
  updateStudent,
  updateStudentName,
} from "./server/store.ts";
import {
  GeminiKeyError,
  SPECIFIC_GUIDELINES,
  askStrictRagIfMatched,
  callGemini,
  getAudioAi,
  retrieveRelevantRagEntries,
} from "./server/ragEngine.ts";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});
const TASK_UPLOADS_DIR = path.resolve(process.cwd(), "data", "task-uploads");

app.use(express.json({ limit: "10mb" }));

// --- Helper functions ---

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

const NON_NAME_WORDS = new Set([
  "batch",
  "student",
  "students",
  "details",
  "detail",
  "info",
  "information",
  "attendance",
  "attendence",
  "present",
  "persent",
  "absent",
  "absnt",
  "abset",
  "online",
  "leave",
  "project",
  "projects",
  "week",
  "report",
  "status",
  "percent",
  "percentage",
  "today",
  "yesterday",
  "tomorrow",
  "date",
  "dates",
  "when",
  "what",
  "who",
  "which",
  "how",
  "many",
  "tell",
  "about",
  "check",
  "give",
  "show",
  "name",
  "his",
  "her",
  "him",
  "she",
  "he",
  "the",
  "for",
  "and",
  "with",
  "from",
  "into",
  "is",
  "in",
  "on",
  "of",
  "to",
  "me",
  "la",
  "ku",
  "oda",
  "nu",
  "ni",
  "oru",
  "pathi",
  "sollu",
  "sollunga",
  "venum",
  "confirm",
  "mark",
  "set",
  "update",
  "change",
  "delete",
  "remove",
  "eligible",
  "risk",
  "below",
  "above",
  "summary",
  "overview",
  "list",
  "all",
  "ella",
  "pannu",
  "panu",
  "pannunga",
  "task",
  "tasks",
  "daily",
  "notes",
  "note",
  "file",
  "maam",
  "mam",
]);

function scoreStudentMatches(studentsList: Student[], text: string): Student[] {
  const qLower = text.toLowerCase();
  const rawTokens = (qLower.match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 2);

  const exactCode = studentsList.filter((s) =>
    rawTokens.includes(s.student_code.toLowerCase())
  );
  if (exactCode.length > 0) {
    return exactCode;
  }

  const nameTokens = rawTokens.filter(
    (tok) => !NON_NAME_WORDS.has(tok) && !/^\d+$/.test(tok)
  );
  if (nameTokens.length === 0) {
    return [];
  }

  let bestScore = 0;
  let bestMatches: Student[] = [];

  for (const s of studentsList) {
    const sName = s.student_name.toLowerCase();
    const nameParts = (sName.match(/[a-z0-9]+/g) || []).filter((p) => p.length >= 2);
    let score = 0;
    for (const tok of nameTokens) {
      if (nameParts.includes(tok) || (tok.length >= 3 && sName.includes(tok))) {
        score += 1;
      }
    }
    if (score > 0) {
      if (score > bestScore) {
        bestScore = score;
        bestMatches = [s];
      } else if (score === bestScore) {
        bestMatches.push(s);
      }
    }
  }

  return bestMatches;
}

function matchStudentsInList(
  studentsList: Student[],
  text: string
): { matched: Student[]; ambiguityMsg: string | null } {
  const hits = scoreStudentMatches(studentsList, text);
  if (hits.length > 1) {
    const choices = hits
      .map((h) => `${h.student_name} (${h.student_code})`)
      .join(", ");
    return {
      matched: [],
      ambiguityMsg: `Intha batch-la multiple students match aagudhu (${choices}). Exact Student ID solli confirm pannunga.`,
    };
  }
  return { matched: hits, ambiguityMsg: null };
}

function findStudentsStrict(
  batchId: number,
  queryText: string,
  history?: Array<{ role: string; content: string }>
): { matched: Student[]; ambiguityMsg: string | null } {
  const qLower = queryText.toLowerCase();
  const batchStudents = getBatchStudents(batchId);

  if (["all students", "ella students", "every student", "all"].some((w) => qLower.includes(w))) {
    if (qLower.includes("student") || qLower.includes("ella")) {
      return { matched: batchStudents, ambiguityMsg: null };
    }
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
  const exactPageOnly =
    /^(attendance\s*report|project\s*report|weekly\s*projects?|attendance|attendence|projects?|tasks?|daily\s*tasks?|updates?|files?)(\s+(page|tab))?[\s!.,?]*$/i.test(
      qLower.trim()
    );

  const navTriggers = [
    "open",
    "opening",
    "go to",
    "goto",
    "move to",
    "take me to",
    "show",
    "switch",
    "navigate",
    "page",
    "tab",
    "ponga",
    "kaattu",
    "thira",
    "open pannu",
  ];
  if (!exactPageOnly && !navTriggers.some((t) => qLower.includes(t))) {
    return null;
  }

  // Do not hijack student/data queries like "show absent today" or "show dinesh attendance"
  const dataQueryGuards = [
    "who",
    "yaaru",
    "how many",
    "ethana",
    "what",
    "enna",
    "notes",
    "note",
    "below",
    "risk",
    "percent",
    "percentage",
    "absent",
    "present",
    "online",
    "completed",
    "pending",
    "yesterday",
    "tomorrow",
  ];
  if (!exactPageOnly && dataQueryGuards.some((g) => qLower.includes(g))) {
    return null;
  }

  if (qLower.includes("attendance report") || qLower.includes("attendence report")) {
    return "Attendance Report";
  }
  if (qLower.includes("project report")) return "Project Report";
  if (qLower.includes("file") || qLower.includes("upload")) return "Files";
  if (qLower.includes("project")) return "Projects";
  if (qLower.includes("attendance") || qLower.includes("attendence")) {
    return "Attendance";
  }
  if (qLower.includes("task") || qLower.includes("update")) return "Tasks";
  return null;
}

type UiActionPayload = {
  type: string;
  [key: string]: any;
};

function detectUiButtonAction(
  qRaw: string,
  qLower: string,
  activePage: string,
  batchesList: Batch[]
): {
  answer: string;
  navigate_to?: string;
  ui_action: UiActionPayload;
} | null {
  const clean = qRaw.trim();
  const cleanLower = qLower.trim();

  // 1. Close / Cancel buttons
  if (/\b(close|hide)\s+(settings?|voice\s+settings?)\b/i.test(cleanLower)) {
    return { answer: "Closing settings.", ui_action: { type: "set_settings_open", open: false } };
  }
  if (/\b(close|hide|exit)\s+(chat(\s+mode)?|chat\s+popup|assistant)\b/i.test(cleanLower)) {
    return { answer: "Closing Chat Mode.", ui_action: { type: "set_chat_open", open: false } };
  }
  if (/\b(close|hide)\s+(chrome\s+)?menu(\s+bar)?\b/i.test(cleanLower)) {
    return { answer: "Closing menu.", ui_action: { type: "set_chrome_menu", open: false } };
  }
  if (/\b(close|hide)\s+(account|profile)(\s+menu)?\b/i.test(cleanLower)) {
    return { answer: "Closing account menu.", ui_action: { type: "set_account_menu", open: false } };
  }
  if (/\b(close|cancel|hide)\s+(add\s+)?project(\s+form)?\b/i.test(cleanLower)) {
    return { answer: "Closing Add New Project form.", ui_action: { type: "close_add_project" } };
  }
  if (/\b(close|cancel|hide)\s+(add\s+)?student(\s+form)?\b/i.test(cleanLower)) {
    return { answer: "Closing Add New Student form.", ui_action: { type: "close_add_student" } };
  }
  if (/\b(close|cancel|hide)\s+manage\s+students?\b/i.test(cleanLower)) {
    return { answer: "Closing Manage Students.", ui_action: { type: "close_manage_students" } };
  }
  if (/^(close(\s+(modal|dialog|popup|analytics|details))?|cancel)[\s!.]*$/i.test(cleanLower)) {
    return { answer: "Closed active dialog.", ui_action: { type: "close_all_modals" } };
  }

  // 2. Auth, Chrome Menu, Chat Mode, Settings, Listening & Voice buttons
  if (/\b(sign\s*out|signout|log\s*out|logout)\b/i.test(cleanLower)) {
    return { answer: "Signing out.", ui_action: { type: "sign_out" } };
  }
  if (/\b(sign\s*up|signup|register|create\s+account|new\s+account)\b/i.test(cleanLower)) {
    return { answer: "Opening Sign Up dialog.", ui_action: { type: "open_auth", mode: "signup" } };
  }
  if (/\b(log\s*in|login|sign\s*in|signin)\b/i.test(cleanLower)) {
    return { answer: "Opening Login dialog.", ui_action: { type: "open_auth", mode: "signin" } };
  }
  if (/\b(open|show)\s+(account|profile)(\s+menu)?\b|\b(account|profile)\s+menu\b/i.test(cleanLower)) {
    return { answer: "Opening account menu.", ui_action: { type: "set_account_menu", open: true } };
  }
  if (/\b(open|show)\s+(chrome\s+)?menu(\s+bar)?\b|\b(chrome\s+menu|three\s+dot\s+menu|menu\s+bar)\b/i.test(cleanLower)) {
    return { answer: "Opening menu.", ui_action: { type: "set_chrome_menu", open: true } };
  }
  if (/\b(open|show)\s+chat(\s+mode)?\b|\bchat\s+mode\b/i.test(cleanLower)) {
    return { answer: "Opening Chat Mode.", ui_action: { type: "set_chat_open", open: true } };
  }

  // Listening On / Off
  if (
    /\b(listening\s+on|turn\s+on\s+listening|enable\s+listening|start\s+listening|mic\s+on|turn\s+on\s+mic|enable\s+mic|resume\s+mic)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Listening turned on.", ui_action: { type: "set_listening", enabled: true } };
  }
  if (
    /\b(listening\s+off|turn\s+off\s+listening|disable\s+listening|stop\s+listening|mic\s+off|turn\s+off\s+mic|disable\s+mic)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Listening turned off.", ui_action: { type: "set_listening", enabled: false } };
  }
  if (/\btoggle\s+(listening|mic)\b/i.test(cleanLower)) {
    return { answer: "Toggling listening.", ui_action: { type: "toggle_listening" } };
  }

  // Robot Visibility On / Off (next to Listening button)
  if (
    /\b(robot\s+on|show\s+robot|turn\s+on\s+robot|enable\s+robot|visible\s+robot)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Robot is now visible on page.", ui_action: { type: "set_show_robot", show: true } };
  }
  if (
    /\b(robot\s+off|hide\s+robot|turn\s+off\s+robot|disable\s+robot|remove\s+robot)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Robot hidden from page.", ui_action: { type: "set_show_robot", show: false } };
  }

  // Voice Mute / Unmute & Female Persona
  if (
    /\b(mute(\s+voice|\s+ai)?|voice\s+off|sound\s+off|voice\s+muted|disable\s+voice)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Voice muted.", ui_action: { type: "set_voice_reply", enabled: false } };
  }
  if (
    /\b(unmute(\s+voice|\s+ai)?|voice\s+on|sound\s+on|enable\s+voice|voice\s+enabled)\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Voice enabled.", ui_action: { type: "set_voice_reply", enabled: true } };
  }
  if (/\b(test\s+female\s+voice|test\s+ai\s+voice|test\s+voice|voice\s+test)\b/i.test(cleanLower)) {
    return { answer: "Testing Zephyr voice.", ui_action: { type: "test_voice" } };
  }
  if (
    /\b(open|show)\s+(voice\s+|listening\s+)?settings?\b|^settings?[\s!.]*$|\b(voice|listening)\s+settings?\b/i.test(
      cleanLower
    )
  ) {
    return { answer: "Opening Settings.", ui_action: { type: "set_settings_open", open: true } };
  }
  if (/\b(record\s+voice|start\s+recording|stop\s+recording)\b|^record[\s!.]*$/i.test(cleanLower)) {
    return { answer: "Toggling voice recording.", ui_action: { type: "toggle_recording" } };
  }

  // 3. Save Grid Changes (Attendance, Projects & Tasks)
  if (
    /\b(save\s+grid(\s+changes)?|save\s+changes|grid\s+save|save\s+(daily\s+)?attendance(\s+grid)?|save\s+(weekly\s+)?projects?(\s+grid)?|save\s+(daily\s+)?tasks?(\s+grid)?|attendance\s+save|projects?\s+save|tasks?\s+save)\b/i.test(
      cleanLower
    ) ||
    /\b(grid|changes)\s+save\s+pannu\b|\bsave\s+pannu\b/i.test(cleanLower)
  ) {
    const targetGrid = cleanLower.includes("task")
      ? "Tasks"
      : cleanLower.includes("project")
      ? "Projects"
      : cleanLower.includes("attendance") || cleanLower.includes("attendence")
      ? "Attendance"
      : activePage === "Tasks"
      ? "Tasks"
      : activePage === "Projects"
      ? "Projects"
      : "Attendance";
    return {
      answer:
        targetGrid === "Tasks"
          ? "Saving task completion grid changes."
          : targetGrid === "Projects"
          ? "Saving project grid changes."
          : "Saving attendance grid changes.",
      ...(activePage !== targetGrid ? { navigate_to: targetGrid } : {}),
      ui_action: { type: "save_grid", page: targetGrid },
    };
  }

  // 4. Bulk Attendance buttons (Mark All Present / Online / Absent)
  if (
    /\b(mark\s+all(\s+as)?\s+present|all\s+present|everyone\s+present|ellorum\s+present|ella\s+present)\b/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Marked all students Present. Say or click Save Grid Changes to save.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "bulk_attendance", status: "Present" },
    };
  }
  if (
    /\b(mark\s+all(\s+as)?\s+online|all\s+online|everyone\s+online|ellorum\s+online|ella\s+online)\b/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Marked all students Online. Say or click Save Grid Changes to save.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "bulk_attendance", status: "Online" },
    };
  }
  if (
    /\b(mark\s+all(\s+as)?\s+absent|all\s+absent|everyone\s+absent|ellorum\s+absent|ella\s+absent)\b/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Marked all students Absent. Say or click Save Grid Changes to save.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "bulk_attendance", status: "Absent" },
    };
  }

  // 5. Attendance Filters & Search
  if (/\b(filter\s+at[\s-]?risk|at[\s-]?risk\s+filter)\b/i.test(cleanLower)) {
    return {
      answer: "Filtered Attendance to At Risk students.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "filter_attendance", filter: "At Risk" },
    };
  }
  if (/\b(filter\s+present|present\s+filter)\b/i.test(cleanLower)) {
    return {
      answer: "Filtered Attendance to Present students.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "filter_attendance", filter: "Present" },
    };
  }
  if (/\b(filter\s+online|online\s+filter)\b/i.test(cleanLower)) {
    return {
      answer: "Filtered Attendance to Online students.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "filter_attendance", filter: "Online" },
    };
  }
  if (/\b(filter\s+absent|absent\s+filter)\b/i.test(cleanLower)) {
    return {
      answer: "Filtered Attendance to Absent students.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "filter_attendance", filter: "Absent" },
    };
  }
  if (/\b(filter\s+all|all\s+filter|clear\s+filter|reset\s+filter)\b/i.test(cleanLower)) {
    return {
      answer: "Showing all students in Attendance.",
      ...(activePage !== "Attendance" ? { navigate_to: "Attendance" } : {}),
      ui_action: { type: "filter_attendance", filter: "All" },
    };
  }
  if (/\b(clear|reset)\s+search\b/i.test(cleanLower)) {
    const searchPage =
      activePage === "Tasks"
        ? "Tasks"
        : activePage === "Projects"
        ? "Projects"
        : "Attendance";
    return {
      answer: "Cleared search.",
      ui_action: { type: "set_search", query: "", page: searchPage },
    };
  }
  const searchMatch = clean.match(/^search\s+(?:student\s+)?(.+)$/i);
  if (searchMatch && searchMatch[1]?.trim()) {
    const qTerm = searchMatch[1].trim();
    const searchPage =
      activePage === "Tasks"
        ? "Tasks"
        : activePage === "Projects"
        ? "Projects"
        : "Attendance";
    return {
      answer: `Searching for "${qTerm}".`,
      ...(activePage !== "Attendance" && activePage !== "Projects" && activePage !== "Tasks"
        ? { navigate_to: "Attendance" }
        : {}),
      ui_action: { type: "set_search", query: qTerm, page: searchPage },
    };
  }

  // 6. Export CSV buttons (Attendance Report & Project Report)
  if (
    /\b(export(\s+to)?\s+csv|download\s+csv|csv\s+(export|download)|export\s+(attendance|project)(\s+report)?(\s+csv)?|download\s+(attendance|project)(\s+report)?(\s+csv)?)\b/i.test(
      cleanLower
    )
  ) {
    const targetReport = cleanLower.includes("project")
      ? "Project Report"
      : cleanLower.includes("attendance") || cleanLower.includes("attendence")
      ? "Attendance Report"
      : activePage === "Project Report"
      ? "Project Report"
      : "Attendance Report";
    return {
      answer: `Exporting ${targetReport} CSV.`,
      ...(activePage !== targetReport ? { navigate_to: targetReport } : {}),
      ui_action: { type: "export_csv", page: targetReport },
    };
  }

  // 7. Add New Student / Manage Students buttons (Attendance Report)
  if (
    /^(open\s+|show\s+|click\s+)?(the\s+)?(add\s+new\s+student|new\s+student|add\s+student)(\s+(button|form|page|modal|pannu))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Add New Student form.",
      ...(activePage !== "Attendance Report" ? { navigate_to: "Attendance Report" } : {}),
      ui_action: { type: "open_add_student" },
    };
  }
  if (
    /\b(manage\s+students?|open\s+manage\s+students?|show\s+manage\s+students?)\b/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Manage Students.",
      ...(activePage !== "Attendance Report" ? { navigate_to: "Attendance Report" } : {}),
      ui_action: { type: "open_manage_students" },
    };
  }

  // 8. Add New Project button / quick create (Projects)
  if (
    /^(open\s+|show\s+|click\s+)?(the\s+)?(add\s+new\s+project|new\s+project|add\s+project)(\s+(button|form|modal|pannu))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Add New Project form.",
      ...(activePage !== "Projects" ? { navigate_to: "Projects" } : {}),
      ui_action: { type: "open_add_project" },
    };
  }
  const addProjTitleMatch = clean.match(
    /^(?:add\s+new\s+project|add\s+project|create\s+(?:new\s+)?project)\s*(?::|-|named|titled)?\s+(.+)$/i
  );
  if (
    addProjTitleMatch &&
    addProjTitleMatch[1]?.trim() &&
    !/\b(button|form|modal|for\s+student|status)\b/i.test(addProjTitleMatch[1])
  ) {
    const title = addProjTitleMatch[1].trim();
    const res = addProjectWeek(title);
    return {
      answer:
        res.added
          ? `Added new project "${res.label}".`
          : `Project "${res.label}" already exists.`,
      ...(activePage !== "Projects" ? { navigate_to: "Projects" } : {}),
      ui_action: { type: "project_column_added", week: res.label },
    };
  }

  // 9. Batch dropdown actions (Add New Batch / Edit Existing Batch)
  if (
    /^(open\s+|show\s+|click\s+)?(the\s+)?(add\s+new\s+batch|new\s+batch|add\s+batch)(\s+(button|form|modal|dialog|popup|pannu))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Add New Batch dialog.",
      ui_action: { type: "open_batch_modal", mode: "add" },
    };
  }
  if (
    /^(open\s+|show\s+|click\s+)?(the\s+)?(edit\s+(existing\s+|current\s+)?batch|update\s+batch|rename\s+batch|edit\s+batch\s+name(\s*(&|and)\s*timing)?)(\s+(button|form|modal|dialog|popup|pannu))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Edit Existing Batch dialog.",
      ui_action: { type: "open_batch_modal", mode: "edit" },
    };
  }

  // 10. Tasks & Guidelines page actions
  if (
    /^(open\s+|show\s+|click\s+)?(the\s+)?(add\s+new\s+task|new\s+task|add\s+task|post\s+task|add\s+daily\s+task)(\s+(button|form|modal|pannu))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Add Daily Task form.",
      ...(activePage !== "Tasks" ? { navigate_to: "Tasks" } : {}),
      ui_action: { type: "open_add_task" },
    };
  }
  if (
    /^(open\s+|show\s+|view\s+)?(course\s+guidelines|official\s+guidelines|guidelines)(\s+(tab|page|section))?[\s!.]*$/i.test(
      cleanLower
    )
  ) {
    return {
      answer: "Opening Course Guidelines in Tasks.",
      ...(activePage !== "Tasks" ? { navigate_to: "Tasks" } : {}),
      ui_action: { type: "show_guidelines" },
    };
  }

  // 11. Open Student Analytics Modal directly
  if (/\b(open|show|view)\b.*\b(analytics|modal|history|details)\b/i.test(cleanLower)) {
    const allStudents = batchesList.flatMap((b) => getBatchStudents(b.batch_id));
    const matches = scoreStudentMatches(allStudents, clean);
    if (matches.length === 1) {
      return {
        answer: `Opening analytics for ${matches[0].student_name} (${matches[0].student_code}).`,
        ui_action: {
          type: "open_student_modal",
          student_code: matches[0].student_code,
        },
      };
    }
  }

  return null;
}

function formatGeminiError(err: any): { status: number; message: string } {
  if (err instanceof GeminiKeyError) {
    return { status: err.statusCode, message: err.message };
  }
  const msg = String(err?.message || err || "Unknown Gemini API error");
  if (
    msg.includes("403") ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("API_KEY_INVALID") ||
    msg.includes("insufficient_scope")
  ) {
    return {
      status: 403,
      message:
        "Gemini API permission/key error. Please check or select your API key in Settings > Secrets.",
    };
  }
  return { status: 500, message: msg };
}

// --- API Routes ---

app.post("/api/transcribe", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "No audio file uploaded" });
      return;
    }
    const audioAi = getAudioAi();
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
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post("/api/tts", async (req, res) => {
  try {
    const rawText = String(req.body?.text || "")
      .replace(/[*#`]/g, "")
      .trim();
    if (!rawText) {
      res.status(400).json({ error: "Text is required for speech synthesis." });
      return;
    }

    const voice = "Zephyr";

    const audioAi = getAudioAi();
    const interaction = await audioAi.interactions.create({
      model: "gemini-3.8-flash-lite-tts",
      input: [
        {
          type: "text",
          text: rawText.slice(0, 1200),
          annotations: [
            {
              type: "speech_metadata",
              style: "Bright, clear, warm, friendly female AI assistant",
            },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: {
        speech_config: [
          {
            language: "en-US",
            voice,
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: "No audio returned from Gemini TTS." });
      return;
    }

    res.json({
      audio: audio.data,
      mime_type: audio.mime_type || "audio/wav",
      voice,
    });
  } catch (err: any) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.get("/api/dashboard/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getDashboardSummary(batchId));
});

app.get("/api/guidelines", (_req, res) => {
  res.json(SPECIFIC_GUIDELINES);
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

app.get("/api/students", (_req, res) => {
  res.json(getAllStudentsWithAttendance());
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

app.put("/api/students/:studentCode", (req, res) => {
  const studentCode = req.params.studentCode;
  const { student_name, batch_id } = req.body || {};
  if (!student_name || !batch_id) {
    res.status(400).json({ error: "student_name and batch_id are required" });
    return;
  }
  const updated = updateStudent(studentCode, String(student_name).trim(), Number(batch_id));
  if (!updated) {
    res.status(404).json({ error: "Student not found" });
    return;
  }
  res.json({ status: "ok" });
});

app.get("/api/students/:studentCode/history", (req, res) => {
  const detail = getStudentDetail(req.params.studentCode);
  if (!detail) {
    res.status(404).json({ error: "Student not found" });
    return;
  }
  res.json(detail);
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

app.post("/api/projects/columns", (req, res) => {
  const projectTitle = String(req.body?.project_title || "").trim();
  if (!projectTitle) {
    res.status(400).json({ error: "project_title is required" });
    return;
  }
  const result = addProjectWeek(projectTitle);
  res.json({ status: "ok", ...result });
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

// --- Daily Tasks, Task File Share & Completion Tracking ---

app.post("/api/tasks/upload", upload.single("file"), (req, res) => {
  try {
    const file = req.file;
    if (!file || !file.buffer || file.size <= 0) {
      res.status(400).json({ error: "A non-empty file is required." });
      return;
    }
    if (!fs.existsSync(TASK_UPLOADS_DIR)) {
      fs.mkdirSync(TASK_UPLOADS_DIR, { recursive: true });
    }
    const safeBase = file.originalname
      .replace(/[^\w.\-() ]+/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 120);
    const storedName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeBase || "task_file"}`;
    const targetPath = path.resolve(TASK_UPLOADS_DIR, storedName);
    if (!targetPath.startsWith(TASK_UPLOADS_DIR + path.sep)) {
      res.status(400).json({ error: "Invalid file path." });
      return;
    }
    fs.writeFileSync(targetPath, file.buffer);
    res.json({
      status: "ok",
      file_name: file.originalname.slice(0, 200),
      download_url: `/api/tasks/files/${encodeURIComponent(storedName)}`,
      content_type: file.mimetype || "application/octet-stream",
      size_bytes: file.size,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to upload task file." });
  }
});

app.get("/api/tasks/files/:storedName", (req, res) => {
  const base = path.basename(String(req.params.storedName || ""));
  if (!base) {
    res.status(400).json({ error: "Invalid file name." });
    return;
  }
  const resolved = path.resolve(TASK_UPLOADS_DIR, base);
  if (!resolved.startsWith(TASK_UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: "Task file not found." });
    return;
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.download(resolved, base);
});

app.get("/api/tasks/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  res.json(getTasksGrid(batchId));
});

app.post("/api/tasks/:batchId", (req, res) => {
  const batchId = Number(req.params.batchId);
  const body = req.body || {};
  const title = String(body.title || "").trim();
  const notes = String(body.notes || "").trim();
  if (!title) {
    res.status(400).json({ error: "Task title is required." });
    return;
  }
  const created = createDailyTask({
    batch_id: batchId,
    task_date: body.task_date ? String(body.task_date).trim() : undefined,
    title,
    notes,
    file_name: body.file_name ? String(body.file_name) : undefined,
    download_url: body.download_url ? String(body.download_url) : undefined,
    storage_path: body.storage_path ? String(body.storage_path) : undefined,
    content_type: body.content_type ? String(body.content_type) : undefined,
    size_bytes: typeof body.size_bytes === "number" ? body.size_bytes : undefined,
  });
  res.status(201).json({ status: "ok", task: created });
});

app.put("/api/tasks/item/:taskId", (req, res) => {
  const taskId = String(req.params.taskId || "");
  const body = req.body || {};
  const updated = updateDailyTask(taskId, {
    task_date: body.task_date !== undefined ? String(body.task_date) : undefined,
    title: body.title !== undefined ? String(body.title) : undefined,
    notes: body.notes !== undefined ? String(body.notes) : undefined,
    file_name: body.file_name,
    download_url: body.download_url,
    storage_path: body.storage_path,
    content_type: body.content_type,
    size_bytes: body.size_bytes,
  });
  if (!updated) {
    res.status(404).json({ error: "Task not found." });
    return;
  }
  res.json({ status: "ok", task: updated });
});

app.delete("/api/tasks/item/:taskId", (req, res) => {
  const ok = deleteDailyTask(String(req.params.taskId || ""));
  if (!ok) {
    res.status(404).json({ error: "Task not found." });
    return;
  }
  res.json({ status: "ok" });
});

app.post("/api/tasks/:batchId/completions", (req, res) => {
  const batchId = Number(req.params.batchId);
  const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
  saveTaskCompletions(batchId, updates);
  res.json({ status: "ok" });
});

// --- Multi-Purpose RAG Keywords & Firebase Sync Endpoints ---

app.get("/api/rag/keywords", (_req, res) => {
  res.json({ entries: getAllRagKeywordEntries() });
});

app.get("/api/workspace/export", (_req, res) => {
  res.json(exportWorkspaceSnapshot());
});

app.post("/api/workspace/sync", (req, res) => {
  const result = importWorkspaceSnapshot(req.body || {});
  res.json({ status: "ok", ...result });
});

app.post("/api/chat", async (req, res) => {
  try {
    const batchId = Number(req.body?.batch_id || 1);
    const activePage = String(req.body?.active_page || "Attendance");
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

    // 00. Friendly Greeting ("hi", "hi dine", "hello", "vanakkam")
    if (
      /^(hi+|hii+|hello+|hey+|vanakkam|hai+|good morning|good afternoon|good evening)(\s+(dine|dinesh|there|ai|assistant))?[\s!.,?]*$/i.test(
        qRaw
      )
    ) {
      res.json({
        answer:
          "Hi! I am Dine. Ask me to open any page, trigger any button, or check student records!",
        greeting: true,
      });
      return;
    }

    // 0A-UI. All App Buttons & Controls (Save Grid, Bulk Attendance, Filters, CSV, Modals, Settings, Auth)
    const uiBtnAction = detectUiButtonAction(qRaw, qLower, activePage, batchesList);
    if (uiBtnAction) {
      res.json(uiBtnAction);
      return;
    }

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
      ) ||
      /^batch\s*\d+[\s!.]*$/i.test(qRaw)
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
        const trPrompt = `Rewrite this exact message clearly in simple natural English without adding any new facts:\n"${lastAssistant}"`;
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
      const bPrompt = `Extract new batch name and timing from: "${qRaw}". If missing timing, use "TBD".`;
      const parsed = cleanJsonResponse(
        await callGemini(bPrompt, {
          json: true,
          schema: {
            type: "object",
            properties: {
              batch_name: { type: "string" },
              timing: { type: "string" },
            },
            required: ["batch_name", "timing"],
          },
        })
      );
      const bName = String(parsed?.batch_name || "").trim();
      const bTime = String(parsed?.timing || "TBD").trim();
      if (bName) {
        const newId = addBatch(bName, bTime);
        res.json({
          answer: `Created ${bName} (${bTime}, ID: ${newId}).`,
          navigate_to: "Tasks",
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
Request: ${qRaw}
`;
      const parsed = cleanJsonResponse(
        await callGemini(extractPrompt, {
          json: true,
          schema: {
            type: "object",
            properties: {
              student_names: {
                type: "array",
                items: { type: "string" },
              },
              batch_id: { type: "integer" },
            },
            required: ["student_names", "batch_id"],
          },
        })
      );
      let namesRaw = parsed?.student_names || [];
      if (typeof namesRaw === "string") namesRaw = [namesRaw];
      const cleanNames = Array.isArray(namesRaw)
        ? namesRaw
            .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
            .map((n) => n.trim())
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
Extract which batch_id to edit, new batch_name (if renaming, else empty string), and new timing (if changing time, else empty string).
Request: "${qRaw}"
`;
      const parsed = cleanJsonResponse(
        await callGemini(ePrompt, {
          json: true,
          schema: {
            type: "object",
            properties: {
              batch_id: { type: "integer" },
              batch_name: { type: "string" },
              timing: { type: "string" },
            },
            required: ["batch_id"],
          },
        })
      );
      const targetBId = Number(parsed?.batch_id || effectiveBatchId);
      const currentB = batchesList.find((b) => b.batch_id === targetBId);
      if (currentB) {
        const newBName = String(parsed?.batch_name || "").trim() || currentB.batch_name;
        const newBTime = String(parsed?.timing || "").trim() || currentB.timing;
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
        const nPrompt = `Current student name: "${matched[0].student_name}". Extract the new name from request: "${qRaw}"`;
        const parsed = cleanJsonResponse(
          await callGemini(nPrompt, {
            json: true,
            schema: {
              type: "object",
              properties: {
                new_name: { type: "string" },
              },
              required: ["new_name"],
            },
          })
        );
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

    // C. Update Weekly Projects, Daily Tasks, or Attendance via Chat (Strict Batch Only)
    const isTaskAction =
      (qLower.includes("task") || qLower.includes("tasks")) &&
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
        "finish",
        "finished",
        "mudich",
        "progress",
        "not started",
      ].some((k) => qLower.includes(k)) &&
      !["who", "yaaru", "what", "enna", "list", "show", "how many", "ethana", "notes"].some(
        (k) => qLower.includes(k)
      );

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
        "below",
        "risk",
        "eligible",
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

      const dynamicWeeks = getWeeklyProjectsGrid(effectiveBatchId).weeks;
      const schemaProps: Record<string, { type: string }> = {};
      for (const wk of dynamicWeeks) {
        schemaProps[wk] = { type: "string" };
      }

      const projExtractPrompt = `
Determine which weekly projects should be updated based on this message: "${qRaw}"
Valid week keys:
${dynamicWeeks.map((wk) => `- "${wk}"`).join("\n")}
Valid status values: "Completed", "In Progress", "Not Started".

Rules:
- "two project" / "2 projects" completed -> mark the first 2 project weeks as "Completed".
- "three project" / "3 projects" completed -> mark the first 3 project weeks as "Completed".
- "all projects" completed -> mark all listed project weeks as "Completed".
- Specific week/project mentioned (e.g., "week 2 mattum complete", "4th project") -> update that week with requested status.
Only include the week keys that should be updated.
`;
      const weekUpdates = cleanJsonResponse(
        await callGemini(projExtractPrompt, {
          json: true,
          schema: {
            type: "object",
            properties: schemaProps,
          },
        })
      );
      if (weekUpdates && typeof weekUpdates === "object" && !Array.isArray(weekUpdates)) {
        const cleanUpdates: Record<string, string> = {};
        for (const [k, v] of Object.entries(weekUpdates)) {
          if (v === "Completed" || v === "In Progress" || v === "Not Started") {
            cleanUpdates[k] = v;
          }
        }
        if (Object.keys(cleanUpdates).length > 0) {
          const payloadList = targets.map((st) => ({
            student_code: st.student_code,
            ...cleanUpdates,
          }));
          saveWeeklyProjects(effectiveBatchId, payloadList);
          const namesStr = targets
            .map((s) => `${s.student_name} (${s.student_code})`)
            .join(", ");
          const summary = Object.entries(cleanUpdates)
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ");
          res.json({
            answer: `Updated projects in ${effectiveBatchLabel} for ${namesStr} -> ${summary}.`,
          });
          return;
        }
      }
    }

    if (isTaskAction) {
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
      const batchTasks = getBatchDailyTasks(effectiveBatchId);
      if (batchTasks.length === 0) {
        res.json({ answer: `${effectiveBatchLabel}-la daily tasks edhuvum illai.` });
        return;
      }
      let targetTask = batchTasks[0];
      for (const bt of batchTasks) {
        if (qLower.includes(bt.title.toLowerCase()) || qLower.includes(bt.task_date)) {
          targetTask = bt;
          break;
        }
      }
      let nextStatus: TaskCompletionStatus = "Completed";
      if (qLower.includes("progress")) nextStatus = "In Progress";
      else if (qLower.includes("not started") || qLower.includes("pending")) nextStatus = "Not Started";

      setSingleTaskCompletionForStudents(
        effectiveBatchId,
        targetTask.task_id,
        targets.map((s) => s.student_code),
        nextStatus
      );
      const namesStr = targets.map((s) => `${s.student_name} (${s.student_code})`).join(", ");
      res.json({
        answer: `Updated daily task "${targetTask.title}" in ${effectiveBatchLabel} for ${namesStr} -> ${nextStatus}.`,
      });
      return;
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

    // E. Read Attendance & Project Records (with disambiguation + no unrequested dates)
    const hasExplicitBatch =
      /\bbatch\s*\d+\b/i.test(qRaw) ||
      batchesList.some((b) => qLower.includes(b.batch_name.toLowerCase()));

    const isAggregateBatchQuery =
      [
        "who is absent",
        "who is present",
        "who is online",
        "below 75",
        "at risk",
        "at-risk",
        "all students",
        "ella students",
        "summary",
        "overview",
        "how many",
        "ethana",
        "list",
        "absent today",
        "present today",
        "online today",
      ].some((k) => qLower.includes(k)) ||
      /\b(absent|present|online|risk|report)\b/.test(qLower) &&
        /\b(who|yaaru|all|list|today)\b/.test(qLower);

    const lastAssistantMsg =
      [...history].reverse().find((m) => m.role === "assistant")?.content || "";
    const isFollowUpConfirmation =
      lastAssistantMsg.includes("confirm pannunga") ||
      lastAssistantMsg.includes("Endha batch") ||
      lastAssistantMsg.includes("Endha student");

    let searchText = qRaw;
    if (isFollowUpConfirmation) {
      // Combine prior user query with user's confirmation ("batch 1", "STU111", etc.)
      const lastUserBeforePrompt = [...history]
        .reverse()
        .find((m) => m.role === "user")?.content;
      const hasCodeInCurrent = /\bSTU\d+\b/i.test(qRaw);
      if (!hasCodeInCurrent && lastUserBeforePrompt) {
        searchText = `${lastUserBeforePrompt} ${qRaw}`;
      }
    }

    const allStudentsAcrossBatches = batchesList.flatMap((b) =>
      getBatchStudents(b.batch_id)
    );
    const searchPool = hasExplicitBatch
      ? getBatchStudents(effectiveBatchId)
      : allStudentsAcrossBatches;

    const studentMatches = isAggregateBatchQuery
      ? []
      : scoreStudentMatches(searchPool, searchText);

    if (studentMatches.length > 1) {
      const distinctBatches = new Set(studentMatches.map((s) => s.batch_id));
      if (!hasExplicitBatch && distinctBatches.size > 1) {
        const choices = studentMatches
          .map((s) => {
            const bName =
              batchesList.find((b) => b.batch_id === s.batch_id)?.batch_name ||
              `Batch ${s.batch_id}`;
            return `${s.student_name} (${s.student_code} - ${bName})`;
          })
          .join(", ");
        res.json({
          answer: `Multiple students match aagudhu: ${choices}. Endha batch and student ID venum nu confirm pannunga?`,
        });
        return;
      }

      const bName =
        batchesList.find((b) => b.batch_id === studentMatches[0].batch_id)?.batch_name ||
        `Batch ${studentMatches[0].batch_id}`;
      const choices = studentMatches
        .map((s) => `${s.student_name} (${s.student_code})`)
        .join(", ");
      res.json({
        answer: `${bName}-la multiple students match aagudhu: ${choices}. Endha student ID (for example, ${studentMatches[0].student_code}) venum nu confirm pannunga?`,
      });
      return;
    }

    const confirmedStudent =
      studentMatches.length === 1 ? studentMatches[0] : null;
    const targetBatchId = confirmedStudent
      ? confirmedStudent.batch_id
      : effectiveBatchId;
    const targetBatchObj = batchesList.find((b) => b.batch_id === targetBatchId);
    const targetBatchLabel = targetBatchObj
      ? `${targetBatchObj.batch_name} (${targetBatchObj.timing})`
      : `Batch ${targetBatchId}`;

    const attRows = getAttendanceReport(targetBatchId);
    const projRows = getProjectReport(targetBatchId);
    const tasksGrid = getTasksGrid(targetBatchId);
    const dailyData = getDailyAttendanceGrid(targetBatchId);
    const dateLogs = getDatewiseAttendanceLogs(targetBatchId);
    const summary = getDashboardSummary(targetBatchId);
    const matchedRagDocs = retrieveRelevantRagEntries(
      qRaw,
      getAllRagKeywordEntries(),
      targetBatchId,
      8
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
      "task",
      "tasks",
      "daily",
      "notes",
      "note",
      "maam",
      "mam",
      "file",
      "shared",
      "upload",
      "rag",
      "keyword",
      "keywords",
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
      "risk",
      "below",
      "75",
      "eligible",
      "shortage",
      "summary",
      "overview",
      "count",
    ];

    if (!confirmedStudent && !dbKeywords.some((k) => qLower.includes(k)) && matchedRagDocs.length === 0) {
      res.json({
        answer:
          "Sorry, naan Batch Attendance, Student Projects, Daily Tasks, and Course Guidelines pathi mattum dhaan answer pannuven.",
      });
      return;
    }

    const wantsDateDetails =
      /\b(date|dates|when|which day|entha date|enna date|ennaiki|history|log|logs|yesterday|tomorrow)\b/i.test(
        qLower
      );

    let factsText = `Batch: ${targetBatchLabel}\n`;

    if (confirmedStudent) {
      const sAtt = attRows.find((r) => r.student_code === confirmedStudent.student_code);
      const sProj = projRows.find((p) => p.student_code === confirmedStudent.student_code);
      const sTaskRow = tasksGrid.rows.find(
        (r) => r.student_code === confirmedStudent.student_code
      );
      const sDaily = (dailyData.rows || []).find(
        (d) => d.student_code === confirmedStudent.student_code
      );
      if (sAtt) {
        const eligibility = sAtt.is_at_risk ? "At Risk (<75%)" : "Eligible (>=75%)";
        const datePart = wantsDateDetails
          ? ` | Dates: [${(dateLogs[sAtt.student_code] || []).join(", ") || "No dated entries"}]`
          : "";
        factsText += `Confirmed Student Record ONLY:\n`;
        factsText += `- ${sAtt.student_name} (${sAtt.student_code}): Present=${sAtt.present_count}, Online=${sAtt.online_count}, Absent=${sAtt.absent_count}, Total=${sAtt.total_days}, Attendance%=${sAtt.attendance_pct}% [${eligibility}]${
          sDaily ? `, TodayStatus=${sDaily.today_status}` : ""
        }${datePart}\n`;
      }
      if (sProj) {
        const projEntries = sProj.project_statuses
          ? Object.entries(sProj.project_statuses)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ")
          : `Week1=${sProj["Week 1"]}, Week2=${sProj["Week 2"]}, Week3=${sProj["Week 3"]}`;
        factsText += `- Weekly Projects: ${projEntries}, Completed=${sProj.completed_count} (${sProj.completion_pct}%)\n`;
      }
      if (sTaskRow && tasksGrid.tasks.length > 0) {
        const taskEntries = tasksGrid.tasks
          .map((t) => `${t.title} (${t.task_date})=${sTaskRow[t.task_id] || "Not Started"}`)
          .join(", ");
        factsText += `- Daily Tasks: ${taskEntries}\n`;
      }
    } else {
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

      factsText += `Total Students in Batch: ${summary.total_students} | Avg Attendance: ${summary.avg_attendance_pct}% | At-Risk (<75%): ${summary.at_risk_count} | Avg Project Completion: ${summary.avg_project_pct}%\n`;
      factsText += `Today Present: ${presentToday.length ? presentToday.join(", ") : "None"}\n`;
      factsText += `Today Online: ${onlineToday.length ? onlineToday.join(", ") : "None"}\n`;
      factsText += `Today Absent: ${absentToday.length ? absentToday.join(", ") : "None"}\n\n`;
      factsText += "Attendance Summary:\n";
      for (const r of attRows) {
        const code = r.student_code;
        const datePart = wantsDateDetails
          ? ` | Dates: [${(dateLogs[code] || []).join(", ") || "No dated entries"}]`
          : "";
        const eligibility = r.is_at_risk ? "At Risk (<75%)" : "Eligible (>=75%)";
        factsText += `- ${r.student_name} (${code}): Present=${r.present_count}, Online=${r.online_count}, Absent=${r.absent_count}, Total=${r.total_days}, Attendance%=${r.attendance_pct}% [${eligibility}]${datePart}\n`;
      }

      factsText += "\nWeekly Project Records:\n";
      for (const p of projRows) {
        const projEntries = p.project_statuses
          ? Object.entries(p.project_statuses)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ")
          : `Week1=${p["Week 1"]}, Week2=${p["Week 2"]}, Week3=${p["Week 3"]}`;
        factsText += `- ${p.student_name} (${p.student_code}): ${projEntries}, Completed=${p.completed_count} (${p.completion_pct}%)\n`;
      }

      if (tasksGrid.tasks.length > 0) {
        factsText += "\nDaily Tasks (Ma'am Notes, Shared Files & Student Completion):\n";
        for (const t of tasksGrid.tasks) {
          const completed = tasksGrid.rows
            .filter((r) => r[t.task_id] === "Completed")
            .map((r) => `${r.student_name} (${r.student_code})`);
          const inProg = tasksGrid.rows
            .filter((r) => r[t.task_id] === "In Progress")
            .map((r) => `${r.student_name} (${r.student_code})`);
          const notStarted = tasksGrid.rows
            .filter((r) => (r[t.task_id] || "Not Started") === "Not Started")
            .map((r) => `${r.student_name} (${r.student_code})`);
          factsText += `- Task "${t.title}" (${t.task_date}): Notes="${t.notes}"${
            t.file_name ? `, SharedFile="${t.file_name}"` : ""
          } | Completed: [${completed.join(", ") || "None"}] | In Progress: [${
            inProg.join(", ") || "None"
          }] | Not Started: [${notStarted.join(", ") || "None"}]\n`;
        }
      }
    }

    if (matchedRagDocs.length > 0) {
      factsText += "\nRelevant RAG Keyword Records:\n";
      for (const doc of matchedRagDocs) {
        factsText += `- [${doc.entity_type}] ${doc.title}: ${doc.content}\n`;
      }
    }

    let recentChat = "";
    if (history.length > 0) {
      const recentItems = history.slice(-4);
      recentChat =
        "\nRecent Conversation Context:\n" +
        recentItems.map((m) => `${m.role || "user"}: ${m.content || ""}`).join("\n");
    }

    const prompt = `
Facts for ${targetBatchLabel}:
${factsText}
${recentChat}

Question: ${qRaw}
`;

    try {
      const answer = await callGemini(prompt, {
        systemInstruction: `You are a strict Batch, Student Attendance, Projects, and Daily Tasks Assistant for ${targetBatchLabel}. Answer ONLY using the provided database facts and RAG Keyword Records. Do NOT use outside knowledge, Google Search, or assumptions. Keep the response clear, concise, and natural to read aloud. Do not use markdown asterisks. When a student is marked Absent, you may naturally refer to it as "leave pottaru" / Absent. CRITICAL RULES: (1) If a single Confirmed Student Record is provided, answer ONLY about that student—never mention any other student. (2) Do NOT mention or list individual calendar dates (like 2026-12-16 or 2026-12-17) unless the user specifically asked for exact dates or a daily task date. (3) If a student or detail is not in the facts, say: "Intha record database-la illai."`,
      });
      res.json({ answer });
    } catch {
      // Deterministic RAG & database synthesis fallback
      if (confirmedStudent) {
        const sAtt = attRows.find((r) => r.student_code === confirmedStudent.student_code);
        const sProj = projRows.find((p) => p.student_code === confirmedStudent.student_code);
        const sTaskRow = tasksGrid.rows.find(
          (r) => r.student_code === confirmedStudent.student_code
        );
        const parts: string[] = [];
        if (sAtt) {
          parts.push(
            `${sAtt.student_name} (${sAtt.student_code}) attendance is ${sAtt.attendance_pct}% (${sAtt.is_at_risk ? "At Risk" : "Eligible"}).`
          );
        }
        if (sProj) {
          parts.push(`Projects completed: ${sProj.completed_count} (${sProj.completion_pct}%).`);
        }
        if (sTaskRow && tasksGrid.tasks.length > 0) {
          const tSummary = tasksGrid.tasks
            .map((t) => `${t.title}: ${sTaskRow[t.task_id] || "Not Started"}`)
            .join(", ");
          parts.push(`Daily Tasks: ${tSummary}.`);
        }
        res.json({
          answer: parts.join(" ") || `${confirmedStudent.student_name} record retrieved.`,
        });
        return;
      }

      if (
        ["task", "tasks", "daily", "notes", "maam", "mam", "file", "mudich"].some((k) =>
          qLower.includes(k)
        )
      ) {
        if (tasksGrid.tasks.length === 0) {
          res.json({ answer: `${targetBatchLabel}-la daily tasks edhuvum illai.` });
          return;
        }
        const taskSummaries = tasksGrid.tasks.map((t) => {
          const completed = tasksGrid.rows
            .filter((r) => r[t.task_id] === "Completed")
            .map((r) => r.student_name);
          const inProg = tasksGrid.rows
            .filter((r) => r[t.task_id] === "In Progress")
            .map((r) => r.student_name);
          const pending = tasksGrid.rows
            .filter((r) => (r[t.task_id] || "Not Started") === "Not Started")
            .map((r) => r.student_name);
          return `${t.title} (${t.task_date})${t.notes ? ` - Ma'am's Notes: ${t.notes}` : ""}${
            t.file_name ? ` [File: ${t.file_name}]` : ""
          } | Completed: ${completed.join(", ") || "None"} | In Progress: ${
            inProg.join(", ") || "None"
          } | Not Started: ${pending.join(", ") || "None"}`;
        });
        res.json({ answer: taskSummaries.join("\n") });
        return;
      }

      if (qLower.includes("below 75") || qLower.includes("at risk") || qLower.includes("at-risk")) {
        const atRisk = attRows.filter((r) => r.is_at_risk);
        res.json({
          answer:
            atRisk.length > 0
              ? `At-risk students (<75%) in ${targetBatchLabel}: ${atRisk
                  .map((r) => `${r.student_name} (${r.attendance_pct}%)`)
                  .join(", ")}.`
              : `No students are below 75% in ${targetBatchLabel}.`,
        });
        return;
      }

      if (["absent", "present", "online"].some((k) => qLower.includes(k))) {
        const todayRows = dailyData.rows || [];
        const targetType = qLower.includes("absent")
          ? "Absent"
          : qLower.includes("online")
          ? "Online"
          : "Present";
        const matchedNames = todayRows
          .filter((r) => r.today_status === targetType)
          .map((r) => `${r.student_name} (${r.student_code})`);
        res.json({
          answer: `${targetType} today in ${targetBatchLabel}: ${
            matchedNames.length > 0 ? matchedNames.join(", ") : "None"
          }.`,
        });
        return;
      }

      if (matchedRagDocs.length > 0) {
        res.json({
          answer: matchedRagDocs
            .slice(0, 3)
            .map((d) => `${d.title}: ${d.content}`)
            .join("\n"),
        });
        return;
      }

      res.json({
        answer: `${targetBatchLabel}: ${summary.total_students} students, Avg Attendance ${summary.avg_attendance_pct}%, Avg Project Completion ${summary.avg_project_pct}%.`,
      });
    }
  } catch (err: any) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// --- Vite / Static Serving ---

async function startServer() {
  const isProd = process.env.NODE_ENV === "production";
  const distDir = path.resolve(process.cwd(), "dist");

  let servedByVite = false;
  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
      servedByVite = true;
    } catch (err) {
      if (!fs.existsSync(path.join(distDir, "index.html"))) {
        throw err;
      }
    }
  }

  if (!servedByVite) {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://localhost:${PORT} (http://0.0.0.0:${PORT})`);
  });
}

startServer();
