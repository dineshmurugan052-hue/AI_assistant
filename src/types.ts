export type NavPage =
  | "Attendance"
  | "Projects"
  | "Tasks"
  | "Attendance Report"
  | "Project Report"
  | "Files";

export type AttendanceStatus = "Present" | "Online" | "Absent";
export type ProjectStatus = "Completed" | "In Progress" | "Not Started";
export type TaskCompletionStatus = "Completed" | "In Progress" | "Not Started";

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
  attendance_pct: number;
  is_at_risk: boolean;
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

export interface DailyTask {
  task_id: string;
  batch_id: number;
  task_date: string;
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

export interface TaskGridResponse {
  tasks: DailyTask[];
  rows: Array<Record<string, string>>;
}

export interface RagKeywordEntry {
  id: string;
  entity_type: "attendance" | "project" | "task" | "student" | "guideline";
  entity_id: string;
  batch_id: number;
  title: string;
  content: string;
  keywords: string[];
}

export interface AttendanceReportDayRecord {
  day_label: string;
  att_date: string;
  att_status: AttendanceStatus | null;
}

export interface AttendanceReportRow {
  student_code: string;
  student_name: string;
  daily_records?: AttendanceReportDayRecord[];
  total_days: number;
  present_count: number;
  online_count: number;
  absent_count: number;
  attendance_pct: number;
  is_at_risk: boolean;
}

export interface ProjectReportRow {
  student_code: string;
  student_name: string;
  weeks?: string[];
  project_statuses?: Record<string, string>;
  "Week 1": string;
  "Week 2": string;
  "Week 3": string;
  completed_count: string;
  completion_pct: number;
}

export interface DashboardSummary {
  total_students: number;
  present_or_online_today: number;
  avg_attendance_pct: number;
  at_risk_count: number;
  at_risk_names: string[];
  avg_project_pct: number;
  total_all_students: number;
}

export interface StudentDetail {
  student_code: string;
  student_name: string;
  batch_id: number;
  attendance_pct: number;
  is_at_risk: boolean;
  present_count: number;
  online_count: number;
  absent_count: number;
  total_days: number;
  history: Array<{
    att_date: string;
    att_status: AttendanceStatus;
  }>;
  projects: Array<{
    week_label: string;
    proj_status: ProjectStatus;
  }>;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}
