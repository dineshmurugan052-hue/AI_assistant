import React from "react";
import { X } from "lucide-react";
import { StudentDetail } from "../types";

interface StudentAnalyticsModalProps {
  student: StudentDetail;
  onClose: () => void;
}

function statusColorHex(status: string): string {
  if (status === "Present" || status === "Completed") return "#10b981";
  if (status === "Online" || status === "In Progress") return "#f59e0b";
  return "#f43f5e";
}

function statusBadgeClass(status: string): string {
  if (status === "Present" || status === "Completed") {
    return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }
  if (status === "Online" || status === "In Progress") {
    return "bg-amber-50 text-amber-700 border-amber-200";
  }
  return "bg-rose-50 text-rose-700 border-rose-200";
}

export const StudentAnalyticsModal: React.FC<StudentAnalyticsModalProps> = ({
  student,
  onClose,
}) => {
  const totalDays = Math.max(student.total_days, 1);
  const presentRatio = student.present_count / totalDays;
  const onlineRatio = student.online_count / totalDays;
  const absentRatio = student.absent_count / totalDays;

  // SVG Donut geometry
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const presentLen = presentRatio * circumference;
  const onlineLen = onlineRatio * circumference;
  const absentLen = absentRatio * circumference;

  // Chronological order (oldest -> newest) for timeline bar chart
  const chronologicalHistory = [...student.history].sort((a, b) =>
    a.att_date.localeCompare(b.att_date)
  );

  const completedProjects = student.projects.filter(
    (p) => p.proj_status === "Completed"
  ).length;
  const projectPct =
    student.projects.length > 0
      ? Math.round((completedProjects / student.projects.length) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl bg-[#f3f2f1] rounded-xl border border-slate-300 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Power BI Style Header Bar */}
        <div className="bg-[#1b2430] text-white px-5 py-3.5 flex items-center justify-between border-b-4 border-[#f2c811]">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-2.5 h-7 rounded-xs bg-[#f2c811]" />
            <div>
              <div className="flex items-center gap-2.5">
                <h3 className="text-lg font-bold tracking-tight">
                  {student.student_name}
                </h3>
                <span className="px-2 py-0.5 text-xs font-mono bg-slate-700 text-slate-200 rounded">
                  {student.student_code}
                </span>
                <span
                  className={`px-2 py-0.5 text-xs font-semibold rounded ${
                    student.is_at_risk
                      ? "bg-rose-500/20 text-rose-300 border border-rose-400/40"
                      : "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                  }`}
                >
                  {student.is_at_risk ? "At Risk (<75%)" : "Eligible (>=75%)"}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Student Performance &amp; Attendance Analytics Report
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-700 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Power BI Canvas Body */}
        <div className="p-4 sm:p-5 space-y-4">
          {/* Top KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white rounded-lg border border-slate-200 border-t-4 border-t-[#118dff] p-3 shadow-2xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Attendance Rate
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-0.5">
                {student.attendance_pct}%
              </div>
              <div className="text-xs text-slate-500">
                {student.total_days} recorded days
              </div>
            </div>

            <div className="bg-white rounded-lg border border-slate-200 border-t-4 border-t-emerald-500 p-3 shadow-2xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Present Days
              </div>
              <div className="text-2xl font-bold text-emerald-700 mt-0.5">
                {student.present_count}
              </div>
              <div className="text-xs text-slate-500">
                {Math.round(presentRatio * 100)}% of sessions
              </div>
            </div>

            <div className="bg-white rounded-lg border border-slate-200 border-t-4 border-t-amber-500 p-3 shadow-2xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Online Days
              </div>
              <div className="text-2xl font-bold text-amber-600 mt-0.5">
                {student.online_count}
              </div>
              <div className="text-xs text-slate-500">
                {Math.round(onlineRatio * 100)}% of sessions
              </div>
            </div>

            <div className="bg-white rounded-lg border border-slate-200 border-t-4 border-t-rose-500 p-3 shadow-2xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Absent Days
              </div>
              <div className="text-2xl font-bold text-rose-600 mt-0.5">
                {student.absent_count}
              </div>
              <div className="text-xs text-slate-500">
                {Math.round(absentRatio * 100)}% of sessions
              </div>
            </div>
          </div>

          {/* Landscape 3-Card Chart Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Chart 1: Donut Chart - Attendance Split */}
            <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-2xs flex flex-col">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-3">
                Attendance Distribution
              </h4>
              <div className="flex-1 flex items-center justify-center gap-5">
                <div className="relative w-32 h-32 shrink-0">
                  <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
                    <circle
                      cx="60"
                      cy="60"
                      r={radius}
                      fill="none"
                      stroke="#e2e8f0"
                      strokeWidth="16"
                    />
                    {presentLen > 0 && (
                      <circle
                        cx="60"
                        cy="60"
                        r={radius}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth="16"
                        strokeDasharray={`${presentLen} ${circumference}`}
                        strokeDashoffset={0}
                      />
                    )}
                    {onlineLen > 0 && (
                      <circle
                        cx="60"
                        cy="60"
                        r={radius}
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="16"
                        strokeDasharray={`${onlineLen} ${circumference}`}
                        strokeDashoffset={-presentLen}
                      />
                    )}
                    {absentLen > 0 && (
                      <circle
                        cx="60"
                        cy="60"
                        r={radius}
                        fill="none"
                        stroke="#f43f5e"
                        strokeWidth="16"
                        strokeDasharray={`${absentLen} ${circumference}`}
                        strokeDashoffset={-(presentLen + onlineLen)}
                      />
                    )}
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-lg font-bold text-slate-900">
                      {student.attendance_pct}%
                    </span>
                    <span className="text-[10px] text-slate-500">Attended</span>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-xs bg-emerald-500 shrink-0" />
                    <span className="text-slate-700 font-medium">Present:</span>
                    <span className="font-bold text-slate-900">
                      {student.present_count}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-xs bg-amber-500 shrink-0" />
                    <span className="text-slate-700 font-medium">Online:</span>
                    <span className="font-bold text-slate-900">
                      {student.online_count}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-xs bg-rose-500 shrink-0" />
                    <span className="text-slate-700 font-medium">Absent:</span>
                    <span className="font-bold text-slate-900">
                      {student.absent_count}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Chart 2: Date-wise Column Chart */}
            <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-2xs flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Daily Attendance Trend
                </h4>
                <span className="text-[11px] text-slate-400">Chronological</span>
              </div>

              <div className="flex-1 flex items-end justify-around gap-2 pt-4 pb-1 px-2 border-b border-slate-200 min-h-[145px]">
                {chronologicalHistory.map((h) => {
                  const heightPct =
                    h.att_status === "Present"
                      ? 100
                      : h.att_status === "Online"
                      ? 72
                      : 32;
                  const barColor = statusColorHex(h.att_status);
                  const shortDate = h.att_date.slice(5); // MM-DD
                  return (
                    <div
                      key={h.att_date}
                      className="flex-1 flex flex-col items-center justify-end h-full max-w-[54px]"
                    >
                      <span
                        className={`text-[10px] font-semibold mb-1 px-1.5 py-0.5 rounded border ${statusBadgeClass(
                          h.att_status
                        )}`}
                      >
                        {h.att_status}
                      </span>
                      <div className="w-full flex-1 flex items-end justify-center">
                        <div
                          className="w-7 sm:w-8 rounded-t-md transition-all"
                          style={{
                            height: `${heightPct}%`,
                            backgroundColor: barColor,
                          }}
                          title={`${h.att_date}: ${h.att_status}`}
                        />
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 mt-1.5">
                        {shortDate}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Chart 3: Weekly Project Horizontal Bar Chart */}
            <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-2xs flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Weekly Project Progress
                </h4>
                <span className="text-xs font-bold text-[#118dff]">
                  {projectPct}% Done
                </span>
              </div>

              <div className="flex-1 flex flex-col justify-center space-y-3.5">
                {student.projects.map((p) => {
                  const barPct =
                    p.proj_status === "Completed"
                      ? 100
                      : p.proj_status === "In Progress"
                      ? 55
                      : 12;
                  const barColor = statusColorHex(p.proj_status);
                  return (
                    <div key={p.week_label}>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-slate-800 truncate pr-2">
                          {p.week_label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border shrink-0 ${statusBadgeClass(
                            p.proj_status
                          )}`}
                        >
                          {p.proj_status}
                        </span>
                      </div>
                      <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${barPct}%`,
                            backgroundColor: barColor,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
