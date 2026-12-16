export type NavPage =
  | "Attendance"
  | "Projects"
  | "Updates"
  | "Attendance Report"
  | "Project Report";

export type AttendanceStatus = "Present" | "Online" | "Absent";
export type ProjectStatus = "Completed" | "In Progress" | "Not Started";

export interface Batch {
  batch_id: number;
  batch_name: string;
  timing: string;
}

export interface AttendanceRow {
  student_code: string;
  student_name: string;
  yesterday_status: AttendanceStatus;
  today_status: AttendanceStatus;
}

export interface AttendanceGridResponse {
  yesterday_date: string;
  today_date: string;
  rows: AttendanceRow[];
}

export interface ProjectGridResponse {
  weeks: string[];
  rows: Array<Record<string, string>>;
}

export interface AttendanceReportRow {
  student_code: string;
  student_name: string;
  total_days: number;
  present_count: number;
  online_count: number;
  absent_count: number;
  attendance_pct: number;
}

export interface ProjectReportRow {
  student_code: string;
  student_name: string;
  "Week 1": string;
  "Week 2": string;
  "Week 3": string;
  completed_count: string;
  completion_pct: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}
