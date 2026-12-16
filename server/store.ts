export type AttendanceStatus = "Present" | "Online" | "Absent";
export type ProjectStatus = "Completed" | "In Progress" | "Not Started";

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

export const WEEKS = [
  "Week 1 (SQL Opt.)",
  "Week 2 (RAG Pipeline)",
  "Week 3 (Gemini App)",
] as const;

export function formatDateISO(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getTodayAndYesterday(): { today: string; yesterday: string } {
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  return {
    today: formatDateISO(now),
    yesterday: formatDateISO(y),
  };
}

// In-memory store replacing MySQL database (ephemeral across container restarts)
let nextBatchId = 4;

const batches: Batch[] = [
  { batch_id: 1, batch_name: "Batch 1", timing: "10:30 AM" },
  { batch_id: 2, batch_name: "Batch 2", timing: "12:00 PM" },
  { batch_id: 3, batch_name: "Batch 3", timing: "3:00 PM" },
];

const students = new Map<string, Student>();
const attendance = new Map<string, AttendanceRecord>(); // key: `${student_code}::${att_date}`
const weeklyProjects = new Map<string, WeeklyProjectRecord>(); // key: `${student_code}::${week_label}`

export function getBatches(): Batch[] {
  return [...batches].sort((a, b) => a.batch_id - b.batch_id);
}

export function addBatch(batchName: string, timing: string): number {
  const batch_id = nextBatchId++;
  batches.push({ batch_id, batch_name: batchName, timing });
  return batch_id;
}

export function updateBatch(batchId: number, batchName: string, timing: string): void {
  const target = batches.find((b) => b.batch_id === batchId);
  if (target) {
    target.batch_name = batchName;
    target.timing = timing;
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
}

export function updateStudentName(studentCode: string, newName: string): void {
  const st = students.get(studentCode);
  if (st) {
    st.student_name = newName;
  }
}

export function getBatchStudents(batchId: number): Student[] {
  return Array.from(students.values())
    .filter((s) => s.batch_id === batchId && s.status === "Active")
    .sort((a, b) => a.student_code.localeCompare(b.student_code));
}

export function generateNextStudentCode(offset = 0): string {
  let maxNum = 0;
  for (const code of students.keys()) {
    const m = code.match(/(\d+)$/);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return `stu${maxNum + 1 + offset}`;
}

export function getDailyAttendanceGrid(batchId: number) {
  const { today, yesterday } = getTodayAndYesterday();
  const batchStudents = getBatchStudents(batchId);

  const rows = batchStudents.map((s) => {
    const yRec = attendance.get(`${s.student_code}::${yesterday}`);
    const tRec = attendance.get(`${s.student_code}::${today}`);
    return {
      student_code: s.student_code,
      student_name: s.student_name,
      yesterday_status: (yRec?.att_status ?? "Present") as AttendanceStatus,
      today_status: (tRec?.att_status ?? "Present") as AttendanceStatus,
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
}

export function getAttendanceReport(batchId: number) {
  const batchStudents = getBatchStudents(batchId);
  return batchStudents.map((s) => {
    const recs = Array.from(attendance.values()).filter(
      (r) => r.student_code === s.student_code
    );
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
      total_days,
      present_count,
      online_count,
      absent_count,
      attendance_pct,
    };
  });
}

export function getProjectReport(batchId: number) {
  const grid = getWeeklyProjectsGrid(batchId);
  const weeks = grid.weeks;
  return grid.rows.map((r) => {
    const done = weeks.filter((wk) => r[wk] === "Completed").length;
    const pct = weeks.length > 0 ? Math.round((done / weeks.length) * 1000) / 10 : 0.0;
    return {
      student_code: r.student_code,
      student_name: r.student_name,
      "Week 1": r["Week 1 (SQL Opt.)"],
      "Week 2": r["Week 2 (RAG Pipeline)"],
      "Week 3": r["Week 3 (Gemini App)"],
      completed_count: `${done} / ${weeks.length}`,
      completion_pct: pct,
    };
  });
}
