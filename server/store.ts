import fs from "fs";
import path from "path";
import { SPECIFIC_GUIDELINES, buildKeywordsList, type RagKeywordDoc } from "./ragEngine.ts";

export type AttendanceStatus = "Present" | "Online" | "Absent";
export type ProjectStatus = "Completed" | "In Progress" | "Not Started";
export type TaskCompletionStatus = "Completed" | "In Progress" | "Not Started";

export interface Batch {
  batch_id: number;
  batch_name: string;
  timing: string;
}

export interface Student {
  student_code: string;
  student_name: string;
  batch_id: number;
  status: string;
}

export interface AttendanceRecord {
  student_code: string;
  batch_id: number;
  att_date: string; // YYYY-MM-DD
  att_status: AttendanceStatus;
}

export interface WeeklyProjectRecord {
  student_code: string;
  batch_id: number;
  week_label: string;
  proj_status: ProjectStatus;
}

export interface DailyTask {
  task_id: string;
  batch_id: number;
  task_date: string; // YYYY-MM-DD
  title: string;
  notes: string;
  file_name?: string;
  download_url?: string;
  storage_path?: string;
  content_type?: string;
  size_bytes?: number;
  keywords: string[];
  created_at: string;
  updated_at: string;
}

export interface TaskCompletionRecord {
  task_id: string;
  student_code: string;
  batch_id: number;
  status: TaskCompletionStatus;
  updated_at: string;
}

export const DEFAULT_WEEKS = [
  "Week 1 (SQL Opt.)",
  "Week 2 (RAG Pipeline)",
  "Week 3 (Gemini App)",
] as const;

export const WEEKS: string[] = [...DEFAULT_WEEKS];

export function formatDateISO(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getDateOffsetISO(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return formatDateISO(d);
}

export function getTodayAndYesterday(): { today: string; yesterday: string } {
  return {
    today: getDateOffsetISO(0),
    yesterday: getDateOffsetISO(-1),
  };
}

// Persistent JSON file store in backend (survives server restarts)
const DATA_DIR = path.resolve(process.cwd(), "data");
const DB_FILE_PATH = path.join(DATA_DIR, "attendance-db.json");

let nextBatchId = 4;

const batches: Batch[] = [
  { batch_id: 1, batch_name: "Batch 1", timing: "10:30 AM" },
  { batch_id: 2, batch_name: "Batch 2", timing: "12:00 PM" },
  { batch_id: 3, batch_name: "Batch 3", timing: "3:00 PM" },
];

const students = new Map<string, Student>();
const attendance = new Map<string, AttendanceRecord>(); // key: `${student_code}::${att_date}`
const weeklyProjects = new Map<string, WeeklyProjectRecord>(); // key: `${student_code}::${week_label}`
const dailyTasks = new Map<string, DailyTask>(); // key: task_id
const taskCompletions = new Map<string, TaskCompletionRecord>(); // key: `${task_id}::${student_code}`

interface PersistedStorePayload {
  nextBatchId: number;
  projectWeeks?: string[];
  batches: Batch[];
  students: Student[];
  attendance: AttendanceRecord[];
  weeklyProjects: WeeklyProjectRecord[];
  dailyTasks?: DailyTask[];
  taskCompletions?: TaskCompletionRecord[];
}

function persistStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload: PersistedStorePayload = {
      nextBatchId,
      projectWeeks: [...WEEKS],
      batches,
      students: Array.from(students.values()),
      attendance: Array.from(attendance.values()),
      weeklyProjects: Array.from(weeklyProjects.values()),
      dailyTasks: Array.from(dailyTasks.values()),
      taskCompletions: Array.from(taskCompletions.values()),
    };
    const tmpPath = `${DB_FILE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf-8");
    fs.renameSync(tmpPath, DB_FILE_PATH);
  } catch (err) {
    console.error("Failed to persist attendance store:", err);
  }
}

function seedDefaultDailyTasks(): void {
  const today = getDateOffsetISO(0);
  const nowIso = new Date().toISOString();

  for (const b of batches) {
    const taskId = `task_b${b.batch_id}_1`;
    if (dailyTasks.has(taskId)) continue;
    const title = "SQL & RAG Revision Task";
    const notes =
      "1. Review today's SQL JOIN and attendance queries.\n2. Prepare 3 RAG keywords for your current project module.\n3. Upload or mark status once tested.";
    dailyTasks.set(taskId, {
      task_id: taskId,
      batch_id: b.batch_id,
      task_date: today,
      title,
      notes,
      keywords: buildKeywordsList(`${title} ${notes}`, ["daily task", `batch ${b.batch_id}`]),
      created_at: nowIso,
      updated_at: nowIso,
    });

    const bStudents = Array.from(students.values()).filter(
      (s) => s.batch_id === b.batch_id && s.status === "Active"
    );
    bStudents.forEach((st, idx) => {
      const status: TaskCompletionStatus =
        idx === 0 ? "Completed" : idx === 1 ? "In Progress" : "Not Started";
      taskCompletions.set(`${taskId}::${st.student_code}`, {
        task_id: taskId,
        student_code: st.student_code,
        batch_id: b.batch_id,
        status,
        updated_at: nowIso,
      });
    });
  }
}

function loadPersistedStore(): boolean {
  try {
    if (!fs.existsSync(DB_FILE_PATH)) {
      return false;
    }
    const raw = fs.readFileSync(DB_FILE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PersistedStorePayload>;
    if (!parsed || !Array.isArray(parsed.students)) {
      return false;
    }

    if (typeof parsed.nextBatchId === "number" && parsed.nextBatchId > 0) {
      nextBatchId = parsed.nextBatchId;
    }
    if (Array.isArray(parsed.projectWeeks) && parsed.projectWeeks.length > 0) {
      const cleaned = parsed.projectWeeks
        .map((w) => String(w || "").trim())
        .filter(Boolean);
      if (cleaned.length > 0) {
        WEEKS.splice(0, WEEKS.length, ...cleaned);
      }
    }
    if (Array.isArray(parsed.batches) && parsed.batches.length > 0) {
      batches.splice(0, batches.length, ...parsed.batches);
    }
    students.clear();
    for (const s of parsed.students) {
      if (s?.student_code) {
        students.set(s.student_code, s);
      }
    }
    attendance.clear();
    if (Array.isArray(parsed.attendance)) {
      for (const a of parsed.attendance) {
        if (a?.student_code && a?.att_date) {
          attendance.set(`${a.student_code}::${a.att_date}`, a);
        }
      }
    }
    weeklyProjects.clear();
    if (Array.isArray(parsed.weeklyProjects)) {
      for (const p of parsed.weeklyProjects) {
        if (p?.student_code && p?.week_label) {
          weeklyProjects.set(`${p.student_code}::${p.week_label}`, p);
        }
      }
    }
    dailyTasks.clear();
    if (Array.isArray(parsed.dailyTasks)) {
      for (const t of parsed.dailyTasks) {
        if (t?.task_id) {
          dailyTasks.set(t.task_id, t);
        }
      }
    }
    taskCompletions.clear();
    if (Array.isArray(parsed.taskCompletions)) {
      for (const tc of parsed.taskCompletions) {
        if (tc?.task_id && tc?.student_code) {
          taskCompletions.set(`${tc.task_id}::${tc.student_code}`, tc);
        }
      }
    }
    if (dailyTasks.size === 0 && students.size > 0) {
      seedDefaultDailyTasks();
      persistStore();
    }
    return true;
  } catch (err) {
    console.error("Failed to load persisted attendance store, reseeding:", err);
    return false;
  }
}

interface SampleSeed {
  code: string;
  name: string;
  batchId: number;
  attHistory: [AttendanceStatus, AttendanceStatus, AttendanceStatus, AttendanceStatus, AttendanceStatus]; // [-4, -3, -2, -1, 0]
  projects: [ProjectStatus, ProjectStatus, ProjectStatus];
}

function seedSampleStudents(): void {
  const sampleRecords: SampleSeed[] = [
    {
      code: "STU101",
      name: "Aarav Kumar",
      batchId: 1,
      attHistory: ["Present", "Present", "Online", "Present", "Present"],
      projects: ["Completed", "Completed", "In Progress"],
    },
    {
      code: "STU102",
      name: "Priya Nair",
      batchId: 1,
      attHistory: ["Present", "Absent", "Present", "Online", "Present"],
      projects: ["Completed", "In Progress", "Not Started"],
    },
    {
      code: "STU103",
      name: "Karthik Raj",
      batchId: 1,
      attHistory: ["Absent", "Present", "Absent", "Online", "Present"],
      projects: ["In Progress", "Not Started", "Not Started"],
    },
    {
      code: "STU104",
      name: "Divya Bharathi",
      batchId: 1,
      attHistory: ["Present", "Present", "Present", "Online", "Present"],
      projects: ["Completed", "Completed", "Completed"],
    },
    {
      code: "STU105",
      name: "Vignesh S",
      batchId: 2,
      attHistory: ["Online", "Present", "Present", "Absent", "Present"],
      projects: ["Completed", "In Progress", "Not Started"],
    },
    {
      code: "STU106",
      name: "Sneha Menon",
      batchId: 2,
      attHistory: ["Absent", "Absent", "Present", "Absent", "Online"],
      projects: ["Not Started", "Not Started", "Not Started"],
    },
    {
      code: "STU107",
      name: "Rahul Verma",
      batchId: 2,
      attHistory: ["Present", "Present", "Absent", "Present", "Present"],
      projects: ["Completed", "Completed", "In Progress"],
    },
    {
      code: "STU108",
      name: "Meenakshi R",
      batchId: 3,
      attHistory: ["Present", "Present", "Present", "Present", "Present"],
      projects: ["Completed", "Completed", "Completed"],
    },
    {
      code: "STU109",
      name: "Arjun Prakash",
      batchId: 3,
      attHistory: ["Present", "Absent", "Absent", "Online", "Absent"],
      projects: ["Completed", "Not Started", "Not Started"],
    },
    {
      code: "STU110",
      name: "Nithya Devi",
      batchId: 3,
      attHistory: ["Online", "Present", "Online", "Present", "Present"],
      projects: ["Completed", "Completed", "In Progress"],
    },
  ];

  const dayOffsets = [-4, -3, -2, -1, 0];

  for (const s of sampleRecords) {
    students.set(s.code, {
      student_code: s.code,
      student_name: s.name,
      batch_id: s.batchId,
      status: "Active",
    });

    dayOffsets.forEach((offset, idx) => {
      const attDate = getDateOffsetISO(offset);
      attendance.set(`${s.code}::${attDate}`, {
        student_code: s.code,
        batch_id: s.batchId,
        att_date: attDate,
        att_status: s.attHistory[idx],
      });
    });

    WEEKS.forEach((wk, idx) => {
      weeklyProjects.set(`${s.code}::${wk}`, {
        student_code: s.code,
        batch_id: s.batchId,
        week_label: wk,
        proj_status: s.projects[idx],
      });
    });
  }
}

if (!loadPersistedStore()) {
  seedSampleStudents();
  seedDefaultDailyTasks();
  persistStore();
}

export function getBatches(): Batch[] {
  return [...batches].sort((a, b) => a.batch_id - b.batch_id);
}

export function addBatch(batchName: string, timing: string): number {
  const batch_id = nextBatchId++;
  batches.push({ batch_id, batch_name: batchName, timing });
  persistStore();
  return batch_id;
}

export function updateBatch(batchId: number, batchName: string, timing: string): void {
  const target = batches.find((b) => b.batch_id === batchId);
  if (target) {
    target.batch_name = batchName;
    target.timing = timing;
    persistStore();
  }
}

export function addStudent(studentCode: string, studentName: string, batchId: number): void {
  students.set(studentCode, {
    student_code: studentCode,
    student_name: studentName,
    batch_id: batchId,
    status: "Active",
  });

  const { today, yesterday } = getTodayAndYesterday();
  for (const d of [yesterday, today]) {
    const key = `${studentCode}::${d}`;
    if (!attendance.has(key)) {
      attendance.set(key, {
        student_code: studentCode,
        batch_id: batchId,
        att_date: d,
        att_status: "Present",
      });
    }
  }

  for (const wk of WEEKS) {
    const key = `${studentCode}::${wk}`;
    if (!weeklyProjects.has(key)) {
      weeklyProjects.set(key, {
        student_code: studentCode,
        batch_id: batchId,
        week_label: wk,
        proj_status: "Not Started",
      });
    }
  }
  for (const t of dailyTasks.values()) {
    if (t.batch_id === batchId) {
      const key = `${t.task_id}::${studentCode}`;
      if (!taskCompletions.has(key)) {
        taskCompletions.set(key, {
          task_id: t.task_id,
          student_code: studentCode,
          batch_id: batchId,
          status: "Not Started",
          updated_at: new Date().toISOString(),
        });
      }
    }
  }
  persistStore();
}

export function updateStudent(
  studentCode: string,
  studentName: string,
  batchId: number
): boolean {
  const st = students.get(studentCode);
  if (!st) return false;
  st.student_name = studentName;
  st.batch_id = batchId;

  for (const rec of attendance.values()) {
    if (rec.student_code === studentCode) {
      rec.batch_id = batchId;
    }
  }
  for (const rec of weeklyProjects.values()) {
    if (rec.student_code === studentCode) {
      rec.batch_id = batchId;
    }
  }
  for (const rec of taskCompletions.values()) {
    if (rec.student_code === studentCode) {
      rec.batch_id = batchId;
    }
  }
  persistStore();
  return true;
}

export function deleteStudent(studentCode: string): void {
  students.delete(studentCode);
  for (const key of Array.from(attendance.keys())) {
    if (key.startsWith(`${studentCode}::`)) {
      attendance.delete(key);
    }
  }
  for (const key of Array.from(weeklyProjects.keys())) {
    if (key.startsWith(`${studentCode}::`)) {
      weeklyProjects.delete(key);
    }
  }
  for (const key of Array.from(taskCompletions.keys())) {
    if (key.endsWith(`::${studentCode}`)) {
      taskCompletions.delete(key);
    }
  }
  persistStore();
}

export function updateStudentName(studentCode: string, newName: string): void {
  const st = students.get(studentCode);
  if (st) {
    st.student_name = newName;
    persistStore();
  }
}

export function getBatchStudents(batchId: number): Student[] {
  return Array.from(students.values())
    .filter((s) => s.batch_id === batchId && s.status === "Active")
    .sort((a, b) => a.student_code.localeCompare(b.student_code));
}

export function generateNextStudentCode(offset = 0): string {
  let maxNum = 100;
  for (const code of students.keys()) {
    const m = code.match(/(\d+)$/);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return `STU${maxNum + 1 + offset}`;
}

export function getDailyAttendanceGrid(batchId: number) {
  const { today, yesterday } = getTodayAndYesterday();
  const batchStudents = getBatchStudents(batchId);
  const attReport = getAttendanceReport(batchId);
  const pctMap = new Map(attReport.map((r) => [r.student_code, r.attendance_pct]));

  const rows = batchStudents.map((s) => {
    const yRec = attendance.get(`${s.student_code}::${yesterday}`);
    const tRec = attendance.get(`${s.student_code}::${today}`);
    const pct = pctMap.get(s.student_code) ?? 100;
    return {
      student_code: s.student_code,
      student_name: s.student_name,
      yesterday_status: (yRec?.att_status ?? "Present") as AttendanceStatus,
      today_status: (tRec?.att_status ?? "Present") as AttendanceStatus,
      attendance_pct: pct,
      is_at_risk: pct < 75,
    };
  });

  return {
    yesterday_date: yesterday,
    today_date: today,
    rows,
  };
}

export function saveTodayAttendance(
  batchId: number,
  updates: Array<{ student_code: string; today_status: AttendanceStatus }>
): void {
  const { today } = getTodayAndYesterday();
  for (const item of updates) {
    if (!item.student_code || !item.today_status) continue;
    attendance.set(`${item.student_code}::${today}`, {
      student_code: item.student_code,
      batch_id: batchId,
      att_date: today,
      att_status: item.today_status,
    });
  }
  persistStore();
}

export function saveAttendanceForDate(
  batchId: number,
  targetDate: string,
  studentCodes: string[],
  status: AttendanceStatus
): void {
  for (const code of studentCodes) {
    attendance.set(`${code}::${targetDate}`, {
      student_code: code,
      batch_id: batchId,
      att_date: targetDate,
      att_status: status,
    });
  }
  persistStore();
}

export function getDatewiseAttendanceLogs(batchId: number): Record<string, string[]> {
  const recs = Array.from(attendance.values())
    .filter((r) => r.batch_id === batchId)
    .sort((a, b) => a.att_date.localeCompare(b.att_date));

  const logs: Record<string, string[]> = {};
  for (const r of recs) {
    if (!logs[r.student_code]) {
      logs[r.student_code] = [];
    }
    logs[r.student_code].push(`${r.att_date}: ${r.att_status}`);
  }
  return logs;
}

export function getStudentDetail(studentCode: string) {
  const st = students.get(studentCode);
  if (!st) return null;

  const history = Array.from(attendance.values())
    .filter((r) => r.student_code === studentCode)
    .sort((a, b) => b.att_date.localeCompare(a.att_date));

  const projects = WEEKS.map((wk) => {
    const rec = weeklyProjects.get(`${studentCode}::${wk}`);
    return {
      week_label: wk,
      proj_status: (rec?.proj_status ?? "Not Started") as ProjectStatus,
    };
  });

  const totalDays = history.length;
  const presentCount = history.filter((r) => r.att_status === "Present").length;
  const onlineCount = history.filter((r) => r.att_status === "Online").length;
  const absentCount = history.filter((r) => r.att_status === "Absent").length;
  const attendancePct =
    totalDays > 0
      ? Math.round(((presentCount + onlineCount) / totalDays) * 1000) / 10
      : 0.0;

  return {
    ...st,
    attendance_pct: attendancePct,
    is_at_risk: attendancePct < 75,
    present_count: presentCount,
    online_count: onlineCount,
    absent_count: absentCount,
    total_days: totalDays,
    history,
    projects,
  };
}

export function getWeeklyProjectsGrid(batchId: number) {
  const batchStudents = getBatchStudents(batchId);
  const rows = batchStudents.map((st) => {
    const rowObj: Record<string, string> = {
      student_code: st.student_code,
      student_name: st.student_name,
    };
    for (const wk of WEEKS) {
      const rec = weeklyProjects.get(`${st.student_code}::${wk}`);
      rowObj[wk] = rec?.proj_status ?? "Not Started";
    }
    return rowObj;
  });

  return {
    weeks: [...WEEKS],
    rows,
  };
}

export function addProjectWeek(projectTitle: string): {
  added: boolean;
  weeks: string[];
  label: string;
} {
  const clean = projectTitle.trim();
  if (!clean) {
    return { added: false, weeks: [...WEEKS], label: "" };
  }
  const exists = WEEKS.some((w) => w.toLowerCase() === clean.toLowerCase());
  if (exists) {
    return { added: false, weeks: [...WEEKS], label: clean };
  }
  WEEKS.push(clean);
  for (const st of students.values()) {
    const key = `${st.student_code}::${clean}`;
    if (!weeklyProjects.has(key)) {
      weeklyProjects.set(key, {
        student_code: st.student_code,
        batch_id: st.batch_id,
        week_label: clean,
        proj_status: "Not Started",
      });
    }
  }
  persistStore();
  return { added: true, weeks: [...WEEKS], label: clean };
}

export function saveWeeklyProjects(
  batchId: number,
  updates: Array<Record<string, string>>
): void {
  for (const item of updates) {
    const code = item.student_code;
    if (!code) continue;
    for (const wk of WEEKS) {
      const val = item[wk];
      if (val === "Completed" || val === "In Progress" || val === "Not Started") {
        weeklyProjects.set(`${code}::${wk}`, {
          student_code: code,
          batch_id: batchId,
          week_label: wk,
          proj_status: val,
        });
      }
    }
  }
  persistStore();
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatShortDateLabel(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  const monthIdx = (parts[1] || 1) - 1;
  const dayNum = parts[2] || 1;
  return `${SHORT_MONTHS[monthIdx] || ""} ${dayNum}`.trim();
}

export function getAttendanceReport(batchId: number) {
  const batchStudents = getBatchStudents(batchId);
  const { today } = getTodayAndYesterday();

  const batchDatesUpToToday: string[] = [];
  for (const s of batchStudents) {
    for (const r of attendance.values()) {
      if (r.student_code === s.student_code && r.att_date <= today) {
        batchDatesUpToToday.push(r.att_date);
      }
    }
  }

  const dayList: string[] = [];
  if (batchStudents.length > 0) {
    const startIso =
      batchDatesUpToToday.length > 0
        ? batchDatesUpToToday.sort()[0]
        : today;
    const [sy, sm, sd] = startIso.split("-").map(Number);
    const cursor = new Date(sy, (sm || 1) - 1, sd || 1);
    let guard = 0;
    while (guard < 366) {
      const iso = formatDateISO(cursor);
      if (iso > today) break;
      dayList.push(iso);
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
    if (dayList.length === 0) {
      dayList.push(today);
    }
  }

  return batchStudents.map((s) => {
    const recs = Array.from(attendance.values()).filter(
      (r) => r.student_code === s.student_code && r.att_date <= today
    );
    const recByDate = new Map(recs.map((r) => [r.att_date, r.att_status]));
    const daily_records = dayList.map((dt) => ({
      day_label: formatShortDateLabel(dt),
      att_date: dt,
      att_status: recByDate.get(dt) ?? null,
    }));

    const total_days = recs.length;
    const present_count = recs.filter((r) => r.att_status === "Present").length;
    const online_count = recs.filter((r) => r.att_status === "Online").length;
    const absent_count = recs.filter((r) => r.att_status === "Absent").length;
    const attendance_pct =
      total_days > 0
        ? Math.round(((present_count + online_count) / total_days) * 1000) / 10
        : 0.0;
    return {
      student_code: s.student_code,
      student_name: s.student_name,
      daily_records,
      total_days,
      present_count,
      online_count,
      absent_count,
      attendance_pct,
      is_at_risk: attendance_pct < 75,
    };
  });
}

export function getProjectReport(batchId: number) {
  const grid = getWeeklyProjectsGrid(batchId);
  const weeks = grid.weeks;
  return grid.rows.map((r) => {
    const done = weeks.filter((wk) => r[wk] === "Completed").length;
    const pct = weeks.length > 0 ? Math.round((done / weeks.length) * 1000) / 10 : 0.0;
    const project_statuses: Record<string, string> = {};
    for (const wk of weeks) {
      project_statuses[wk] = r[wk] ?? "Not Started";
    }
    return {
      student_code: r.student_code,
      student_name: r.student_name,
      weeks,
      project_statuses,
      "Week 1": r[weeks[0]] ?? "Not Started",
      "Week 2": r[weeks[1]] ?? "Not Started",
      "Week 3": r[weeks[2]] ?? "Not Started",
      completed_count: `${done} / ${weeks.length}`,
      completion_pct: pct,
    };
  });
}

export function getDashboardSummary(batchId: number) {
  const attReport = getAttendanceReport(batchId);
  const projReport = getProjectReport(batchId);
  const daily = getDailyAttendanceGrid(batchId);

  const totalStudents = attReport.length;
  const avgAttendancePct =
    totalStudents > 0
      ? Math.round(
          (attReport.reduce((acc, r) => acc + r.attendance_pct, 0) / totalStudents) * 10
        ) / 10
      : 0;
  const atRiskStudents = attReport.filter((r) => r.attendance_pct < 75);
  const avgProjectPct =
    projReport.length > 0
      ? Math.round(
          (projReport.reduce((acc, r) => acc + r.completion_pct, 0) / projReport.length) *
            10
        ) / 10
      : 0;

  const presentOrOnlineToday = daily.rows.filter(
    (r) => r.today_status === "Present" || r.today_status === "Online"
  ).length;

  return {
    total_students: totalStudents,
    present_or_online_today: presentOrOnlineToday,
    avg_attendance_pct: avgAttendancePct,
    at_risk_count: atRiskStudents.length,
    at_risk_names: atRiskStudents.map((s) => `${s.student_name} (${s.attendance_pct}%)`),
    avg_project_pct: avgProjectPct,
    total_all_students: students.size,
  };
}

export function getAllStudentsWithAttendance() {
  const allStudents = Array.from(students.values()).sort((a, b) =>
    a.student_code.localeCompare(b.student_code)
  );
  return allStudents.map((s) => {
    const batchObj = batches.find((b) => b.batch_id === s.batch_id);
    const records = Array.from(attendance.values())
      .filter((r) => r.student_code === s.student_code)
      .sort((a, b) => a.att_date.localeCompare(b.att_date));
    const totalDays = records.length;
    const presentCount = records.filter((r) => r.att_status === "Present").length;
    const onlineCount = records.filter((r) => r.att_status === "Online").length;
    const absentCount = records.filter((r) => r.att_status === "Absent").length;
    const attendancePct =
      totalDays > 0
        ? Math.round(((presentCount + onlineCount) / totalDays) * 1000) / 10
        : 0.0;

    return {
      student_code: s.student_code,
      student_name: s.student_name,
      batch_id: s.batch_id,
      batch_name: batchObj?.batch_name || `Batch ${s.batch_id}`,
      status: s.status,
      total_days: totalDays,
      present_count: presentCount,
      online_count: onlineCount,
      absent_count: absentCount,
      attendance_pct: attendancePct,
      attendance_records: records,
    };
  });
}

// --- Daily Tasks & Completion Tracking ---

export function getBatchDailyTasks(batchId: number): DailyTask[] {
  return Array.from(dailyTasks.values())
    .filter((t) => t.batch_id === batchId)
    .sort((a, b) => {
      const cmp = b.task_date.localeCompare(a.task_date);
      return cmp !== 0 ? cmp : b.created_at.localeCompare(a.created_at);
    });
}

export function getTasksGrid(batchId: number): {
  tasks: DailyTask[];
  rows: Array<Record<string, string>>;
} {
  const tasks = getBatchDailyTasks(batchId);
  const batchStudents = getBatchStudents(batchId);

  const rows = batchStudents.map((st) => {
    const rowObj: Record<string, string> = {
      student_code: st.student_code,
      student_name: st.student_name,
    };
    for (const t of tasks) {
      const rec = taskCompletions.get(`${t.task_id}::${st.student_code}`);
      rowObj[t.task_id] = rec?.status ?? "Not Started";
    }
    return rowObj;
  });

  return { tasks, rows };
}

export function createDailyTask(input: {
  batch_id: number;
  task_date?: string;
  title: string;
  notes: string;
  file_name?: string;
  download_url?: string;
  storage_path?: string;
  content_type?: string;
  size_bytes?: number;
  task_id?: string;
}): DailyTask {
  const nowIso = new Date().toISOString();
  const taskId =
    input.task_id ||
    `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const taskDate = (input.task_date || getDateOffsetISO(0)).trim();
  const title = input.title.trim().slice(0, 160);
  const notes = input.notes.trim().slice(0, 2000);
  const keywords = buildKeywordsList(
    `${title} ${notes} ${input.file_name || ""}`,
    ["daily task", "maam task", `batch ${input.batch_id}`, taskDate]
  );

  const created: DailyTask = {
    task_id: taskId,
    batch_id: input.batch_id,
    task_date: taskDate,
    title,
    notes,
    ...(input.file_name ? { file_name: input.file_name.slice(0, 200) } : {}),
    ...(input.download_url ? { download_url: input.download_url.slice(0, 2000) } : {}),
    ...(input.storage_path ? { storage_path: input.storage_path.slice(0, 400) } : {}),
    ...(input.content_type ? { content_type: input.content_type.slice(0, 150) } : {}),
    ...(typeof input.size_bytes === "number" ? { size_bytes: input.size_bytes } : {}),
    keywords,
    created_at: nowIso,
    updated_at: nowIso,
  };

  dailyTasks.set(taskId, created);

  for (const st of getBatchStudents(input.batch_id)) {
    const key = `${taskId}::${st.student_code}`;
    if (!taskCompletions.has(key)) {
      taskCompletions.set(key, {
        task_id: taskId,
        student_code: st.student_code,
        batch_id: input.batch_id,
        status: "Not Started",
        updated_at: nowIso,
      });
    }
  }

  persistStore();
  return created;
}

export function updateDailyTask(
  taskId: string,
  patch: Partial<{
    task_date: string;
    title: string;
    notes: string;
    file_name?: string;
    download_url?: string;
    storage_path?: string;
    content_type?: string;
    size_bytes?: number;
  }>
): DailyTask | null {
  const existing = dailyTasks.get(taskId);
  if (!existing) return null;

  const nextTitle =
    patch.title !== undefined ? patch.title.trim().slice(0, 160) : existing.title;
  const nextNotes =
    patch.notes !== undefined ? patch.notes.trim().slice(0, 2000) : existing.notes;
  const nextDate =
    patch.task_date !== undefined ? patch.task_date.trim() : existing.task_date;

  const updated: DailyTask = {
    ...existing,
    task_date: nextDate || existing.task_date,
    title: nextTitle || existing.title,
    notes: nextNotes,
    file_name: patch.file_name !== undefined ? patch.file_name : existing.file_name,
    download_url: patch.download_url !== undefined ? patch.download_url : existing.download_url,
    storage_path: patch.storage_path !== undefined ? patch.storage_path : existing.storage_path,
    content_type: patch.content_type !== undefined ? patch.content_type : existing.content_type,
    size_bytes: patch.size_bytes !== undefined ? patch.size_bytes : existing.size_bytes,
    keywords: buildKeywordsList(
      `${nextTitle} ${nextNotes} ${patch.file_name ?? existing.file_name ?? ""}`,
      ["daily task", "maam task", `batch ${existing.batch_id}`, nextDate || existing.task_date]
    ),
    updated_at: new Date().toISOString(),
  };

  dailyTasks.set(taskId, updated);
  persistStore();
  return updated;
}

export function deleteDailyTask(taskId: string): boolean {
  if (!dailyTasks.has(taskId)) return false;
  dailyTasks.delete(taskId);
  for (const key of Array.from(taskCompletions.keys())) {
    if (key.startsWith(`${taskId}::`)) {
      taskCompletions.delete(key);
    }
  }
  persistStore();
  return true;
}

export function saveTaskCompletions(
  batchId: number,
  updates: Array<Record<string, string>>
): void {
  const batchTasks = getBatchDailyTasks(batchId);
  const nowIso = new Date().toISOString();

  for (const item of updates) {
    const code = item.student_code;
    if (!code) continue;
    for (const t of batchTasks) {
      const val = item[t.task_id];
      if (val === "Completed" || val === "In Progress" || val === "Not Started") {
        taskCompletions.set(`${t.task_id}::${code}`, {
          task_id: t.task_id,
          student_code: code,
          batch_id: batchId,
          status: val,
          updated_at: nowIso,
        });
      }
    }
  }
  persistStore();
}

export function setSingleTaskCompletionForStudents(
  batchId: number,
  taskId: string,
  studentCodes: string[],
  status: TaskCompletionStatus
): void {
  const nowIso = new Date().toISOString();
  for (const code of studentCodes) {
    taskCompletions.set(`${taskId}::${code}`, {
      task_id: taskId,
      student_code: code,
      batch_id: batchId,
      status,
      updated_at: nowIso,
    });
  }
  persistStore();
}

// --- Multi-Purpose RAG Keywords Index ---

export function getAllRagKeywordEntries(): RagKeywordDoc[] {
  const docs: RagKeywordDoc[] = [];

  // 1. Course Guidelines
  SPECIFIC_GUIDELINES.forEach((rule, idx) => {
    docs.push({
      id: `guideline_${idx + 1}`,
      entity_type: "guideline",
      entity_id: `guideline_${idx + 1}`,
      batch_id: 0,
      title: `Course Guideline ${idx + 1}`,
      content: rule,
      keywords: buildKeywordsList(rule, ["guideline", "policy", "rule"]),
    });
  });

  // 2. Batches, Students, Attendance, and Weekly Projects
  for (const b of batches) {
    const attRows = getAttendanceReport(b.batch_id);
    const projRows = getProjectReport(b.batch_id);
    const projByCode = new Map(projRows.map((p) => [p.student_code, p]));

    for (const sAtt of attRows) {
      const sProj = projByCode.get(sAtt.student_code);
      const riskLabel = sAtt.is_at_risk ? "At Risk below 75%" : "Eligible >=75%";
      const attSummary = `${sAtt.student_name} (${sAtt.student_code}) in ${b.batch_name} (${b.timing}): Present=${sAtt.present_count}, Online=${sAtt.online_count}, Absent=${sAtt.absent_count}, Total=${sAtt.total_days}, Attendance=${sAtt.attendance_pct}% (${riskLabel}).`;

      docs.push({
        id: `att_${sAtt.student_code}`,
        entity_type: "attendance",
        entity_id: sAtt.student_code,
        batch_id: b.batch_id,
        title: `${sAtt.student_name} (${sAtt.student_code}) Attendance`,
        content: attSummary,
        keywords: buildKeywordsList(attSummary, [
          sAtt.student_code.toLowerCase(),
          sAtt.student_name.toLowerCase(),
          b.batch_name.toLowerCase(),
          "attendance",
          sAtt.is_at_risk ? "at risk" : "eligible",
        ]),
      });

      if (sProj) {
        const projStatusStr = sProj.project_statuses
          ? Object.entries(sProj.project_statuses)
              .map(([wk, st]) => `${wk}: ${st}`)
              .join(", ")
          : "";
        const projSummary = `${sAtt.student_name} (${sAtt.student_code}) in ${b.batch_name} Projects: ${projStatusStr}. Completed=${sProj.completed_count} (${sProj.completion_pct}%).`;
        docs.push({
          id: `proj_${sAtt.student_code}`,
          entity_type: "project",
          entity_id: sAtt.student_code,
          batch_id: b.batch_id,
          title: `${sAtt.student_name} (${sAtt.student_code}) Projects`,
          content: projSummary,
          keywords: buildKeywordsList(projSummary, [
            sAtt.student_code.toLowerCase(),
            sAtt.student_name.toLowerCase(),
            b.batch_name.toLowerCase(),
            "project",
            ...WEEKS.map((w) => w.toLowerCase()),
          ]),
        });
      }
    }

    // 3. Daily Tasks + Ma'am's Notes + Shared File + Who Completed
    const bTasks = getBatchDailyTasks(b.batch_id);
    const bStudents = getBatchStudents(b.batch_id);
    for (const t of bTasks) {
      const completedNames: string[] = [];
      const inProgressNames: string[] = [];
      const notStartedNames: string[] = [];
      for (const st of bStudents) {
        const status = taskCompletions.get(`${t.task_id}::${st.student_code}`)?.status ?? "Not Started";
        if (status === "Completed") completedNames.push(`${st.student_name} (${st.student_code})`);
        else if (status === "In Progress") inProgressNames.push(`${st.student_name} (${st.student_code})`);
        else notStartedNames.push(`${st.student_name} (${st.student_code})`);
      }

      const taskContent = [
        `Daily Task "${t.title}" (${t.task_date}) for ${b.batch_name} (${b.timing}).`,
        `Notes / What to do: ${t.notes || "No notes"}`,
        t.file_name ? `Shared File: ${t.file_name}` : "Shared File: None",
        `Completed (${completedNames.length}): ${completedNames.join(", ") || "None"}`,
        `In Progress (${inProgressNames.length}): ${inProgressNames.join(", ") || "None"}`,
        `Not Started (${notStartedNames.length}): ${notStartedNames.join(", ") || "None"}`,
      ].join(" ");

      docs.push({
        id: `task_${t.task_id}`,
        entity_type: "task",
        entity_id: t.task_id,
        batch_id: b.batch_id,
        title: `${t.title} (${t.task_date})`,
        content: taskContent.slice(0, 1950),
        keywords: buildKeywordsList(taskContent, [
          ...t.keywords,
          t.title.toLowerCase(),
          t.task_date,
          "task",
          "daily task",
          "completed",
          "notes",
        ]),
      });
    }
  }

  return docs;
}

// --- Firebase Sync Snapshot Export / Import ---

export function exportWorkspaceSnapshot() {
  return {
    nextBatchId,
    projectWeeks: [...WEEKS],
    batches: getBatches(),
    students: Array.from(students.values()),
    attendance: Array.from(attendance.values()),
    weeklyProjects: Array.from(weeklyProjects.values()),
    dailyTasks: Array.from(dailyTasks.values()),
    taskCompletions: Array.from(taskCompletions.values()),
    ragKeywords: getAllRagKeywordEntries(),
  };
}

export function importWorkspaceSnapshot(payload: {
  batches?: Batch[];
  students?: Student[];
  attendance?: AttendanceRecord[];
  weeklyProjects?: WeeklyProjectRecord[];
  dailyTasks?: DailyTask[];
  taskCompletions?: TaskCompletionRecord[];
}): { imported: boolean } {
  let changed = false;

  if (Array.isArray(payload.batches) && payload.batches.length > 0) {
    batches.splice(0, batches.length, ...payload.batches);
    const maxB = batches.reduce((m, b) => Math.max(m, Number(b.batch_id) || 0), 0);
    if (maxB >= nextBatchId) nextBatchId = maxB + 1;
    changed = true;
  }

  if (Array.isArray(payload.students) && payload.students.length > 0) {
    students.clear();
    for (const s of payload.students) {
      if (s?.student_code) students.set(s.student_code, s);
    }
    changed = true;
  }

  if (Array.isArray(payload.attendance) && payload.attendance.length > 0) {
    attendance.clear();
    for (const a of payload.attendance) {
      if (a?.student_code && a?.att_date) {
        attendance.set(`${a.student_code}::${a.att_date}`, a);
      }
    }
    changed = true;
  }

  if (Array.isArray(payload.weeklyProjects) && payload.weeklyProjects.length > 0) {
    weeklyProjects.clear();
    const seenWeeks = new Set<string>();
    for (const p of payload.weeklyProjects) {
      if (p?.student_code && p?.week_label) {
        weeklyProjects.set(`${p.student_code}::${p.week_label}`, p);
        seenWeeks.add(p.week_label);
      }
    }
    for (const wk of seenWeeks) {
      if (!WEEKS.includes(wk)) WEEKS.push(wk);
    }
    changed = true;
  }

  if (Array.isArray(payload.dailyTasks) && payload.dailyTasks.length > 0) {
    dailyTasks.clear();
    for (const t of payload.dailyTasks) {
      if (t?.task_id) dailyTasks.set(t.task_id, t);
    }
    changed = true;
  }

  if (Array.isArray(payload.taskCompletions) && payload.taskCompletions.length > 0) {
    taskCompletions.clear();
    for (const tc of payload.taskCompletions) {
      if (tc?.task_id && tc?.student_code) {
        taskCompletions.set(`${tc.task_id}::${tc.student_code}`, tc);
      }
    }
    changed = true;
  }

  if (changed) {
    persistStore();
  }
  return { imported: changed };
}

