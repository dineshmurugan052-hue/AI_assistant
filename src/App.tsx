import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import {
  AttendanceGridResponse,
  AttendanceReportRow,
  AttendanceStatus,
  Batch,
  NavPage,
  ProjectGridResponse,
  ProjectReportRow,
  ProjectStatus,
} from "./types";
import { ChatPanel } from "./components/ChatPanel";

const NAV_ITEMS: NavPage[] = [
  "Attendance",
  "Projects",
  "Updates",
  "Attendance Report",
  "Project Report",
];

type UpdateAction =
  | "Add New Student"
  | "Add New Batch"
  | "Edit Batch Name & Timing"
  | "Edit Attendance";

function toCsv(rows: Array<Record<string, any>>): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escapeCell = (val: any) => {
    const str = String(val ?? "");
    if (str.includes(",") || str.includes('"') || str.includes("\n")) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCell).join(","),
    ...rows.map((r) => headers.map((h) => escapeCell(r[h])).join(",")),
  ];
  return lines.join("\n");
}

function downloadCsv(filename: string, csvText: string) {
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const [activePage, setActivePage] = useState<NavPage>("Attendance");
  const [batches, setBatches] = useState<Batch[]>([
    { batch_id: 1, batch_name: "Batch 1", timing: "10:30 AM" },
    { batch_id: 2, batch_name: "Batch 2", timing: "12:00 PM" },
    { batch_id: 3, batch_name: "Batch 3", timing: "3:00 PM" },
  ]);
  const [selectedBatchId, setSelectedBatchId] = useState<number>(1);
  const [refreshTick, setRefreshTick] = useState(0);

  // Attendance state
  const [attData, setAttData] = useState<AttendanceGridResponse>({
    yesterday_date: "",
    today_date: "",
    rows: [],
  });
  const [attSearch, setAttSearch] = useState("");
  const [attSuccess, setAttSuccess] = useState<string | null>(null);

  // Projects state
  const [projData, setProjData] = useState<ProjectGridResponse>({
    weeks: [],
    rows: [],
  });
  const [projSearch, setProjSearch] = useState("");
  const [projSuccess, setProjSuccess] = useState<string | null>(null);

  // Updates state
  const [updateAction, setUpdateAction] = useState<UpdateAction>("Add New Student");
  const [studentCode, setStudentCode] = useState("");
  const [studentName, setStudentName] = useState("");
  const [studentTargetBatchId, setStudentTargetBatchId] = useState<number>(1);
  const [newBatchName, setNewBatchName] = useState("");
  const [newBatchTiming, setNewBatchTiming] = useState("");
  const [editBatchName, setEditBatchName] = useState("");
  const [editBatchTiming, setEditBatchTiming] = useState("");
  const [updateSuccess, setUpdateSuccess] = useState<string | null>(null);

  // Reports state
  const [attReport, setAttReport] = useState<AttendanceReportRow[]>([]);
  const [projReport, setProjReport] = useState<ProjectReportRow[]>([]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const fetchBatches = useCallback(async () => {
    try {
      const r = await fetch("/api/batches");
      if (r.ok) {
        const list: Batch[] = await r.json();
        if (list.length > 0) {
          setBatches(list);
        }
      }
    } catch {
      // Keep fallback batches
    }
  }, []);

  useEffect(() => {
    void fetchBatches();
  }, [fetchBatches, refreshTick]);

  useEffect(() => {
    setStudentTargetBatchId(selectedBatchId);
    const currentB = batches.find((b) => b.batch_id === selectedBatchId);
    if (currentB) {
      setEditBatchName(currentB.batch_name);
      setEditBatchTiming(currentB.timing);
    }
  }, [selectedBatchId, batches]);

  useEffect(() => {
    const loadActivePageData = async () => {
      try {
        if (activePage === "Attendance") {
          const r = await fetch(`/api/attendance/${selectedBatchId}`);
          if (r.ok) setAttData(await r.json());
        } else if (activePage === "Projects") {
          const r = await fetch(`/api/projects/${selectedBatchId}`);
          if (r.ok) setProjData(await r.json());
        } else if (activePage === "Attendance Report") {
          const r = await fetch(`/api/reports/attendance/${selectedBatchId}`);
          if (r.ok) setAttReport(await r.json());
        } else if (activePage === "Project Report") {
          const r = await fetch(`/api/reports/projects/${selectedBatchId}`);
          if (r.ok) setProjReport(await r.json());
        }
      } catch {
        // Ignore transient errors
      }
    };
    void loadActivePageData();
  }, [activePage, selectedBatchId, refreshTick]);

  const selectedBatchLabel = useMemo(() => {
    const found = batches.find((b) => b.batch_id === selectedBatchId);
    return found ? `${found.batch_name} (${found.timing})` : `Batch ${selectedBatchId}`;
  }, [batches, selectedBatchId]);

  const filteredAttRows = useMemo(() => {
    const q = attSearch.trim().toLowerCase();
    if (!q) return attData.rows;
    return attData.rows.filter(
      (r) =>
        r.student_name.toLowerCase().includes(q) ||
        r.student_code.toLowerCase().includes(q)
    );
  }, [attData.rows, attSearch]);

  const filteredProjRows = useMemo(() => {
    const q = projSearch.trim().toLowerCase();
    if (!q) return projData.rows;
    return projData.rows.filter(
      (r) =>
        r.student_name.toLowerCase().includes(q) ||
        r.student_code.toLowerCase().includes(q)
    );
  }, [projData.rows, projSearch]);

  const attCounts = useMemo(() => {
    const p = filteredAttRows.filter((r) => r.today_status === "Present").length;
    const o = filteredAttRows.filter((r) => r.today_status === "Online").length;
    const a = filteredAttRows.filter((r) => r.today_status === "Absent").length;
    return { total: filteredAttRows.length, p, o, a };
  }, [filteredAttRows]);

  const handleSaveAttendance = async () => {
    setAttSuccess(null);
    const updates = filteredAttRows.map((row) => ({
      student_code: row.student_code,
      today_status: row.today_status,
    }));
    await fetch(`/api/attendance/${selectedBatchId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates }),
    });
    setAttSuccess("Today's attendance save aagiduchu!");
    triggerRefresh();
  };

  const handleSaveProjects = async () => {
    setProjSuccess(null);
    await fetch(`/api/projects/${selectedBatchId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: filteredProjRows }),
    });
    setProjSuccess("Weekly project status save aagiduchu!");
    triggerRefresh();
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdateSuccess(null);
    if (!studentCode.trim() || !studentName.trim()) return;
    await fetch("/api/students", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        student_code: studentCode.trim(),
        student_name: studentName.trim(),
        batch_id: studentTargetBatchId,
      }),
    });
    setUpdateSuccess(`${studentName.trim()} (${studentCode.trim()}) added!`);
    setStudentCode("");
    setStudentName("");
    triggerRefresh();
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdateSuccess(null);
    if (!newBatchName.trim() || !newBatchTiming.trim()) return;
    await fetch("/api/batches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch_name: newBatchName.trim(),
        timing: newBatchTiming.trim(),
      }),
    });
    setUpdateSuccess(`${newBatchName.trim()} (${newBatchTiming.trim()}) created!`);
    setNewBatchName("");
    setNewBatchTiming("");
    triggerRefresh();
  };

  const handleEditBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdateSuccess(null);
    if (!editBatchName.trim() || !editBatchTiming.trim()) return;
    await fetch(`/api/batches/${selectedBatchId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch_name: editBatchName.trim(),
        timing: editBatchTiming.trim(),
      }),
    });
    setUpdateSuccess("Batch updated!");
    triggerRefresh();
  };

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-white text-[#262730]">
      {/* Sidebar */}
      <aside className="w-full md:w-64 shrink-0 bg-[#f0f2f6] border-b md:border-b-0 md:border-r border-gray-200 p-5">
        <h2 className="text-base font-semibold text-gray-900 mb-4">
          Batch &amp; Student Control
        </h2>
        <nav className="flex flex-row md:flex-col gap-2 overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const isActive = activePage === item;
            return (
              <button
                key={item}
                type="button"
                onClick={() => {
                  setActivePage(item);
                  setAttSuccess(null);
                  setProjSuccess(null);
                  setUpdateSuccess(null);
                }}
                className={`text-left px-3.5 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? "bg-[#ff4b4b] text-white"
                    : "bg-white text-gray-800 border border-gray-300 hover:bg-gray-50"
                }`}
              >
                {item}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 md:p-7 max-w-[1440px]">
        <h1 className="text-2xl font-bold text-gray-900 mb-4">
          Batch &amp; Student Attendance Copilot
        </h1>

        <div className="mb-6 max-w-sm">
          <label
            htmlFor="batch-selector"
            className="block text-sm font-medium text-gray-700 mb-1.5"
          >
            Select Batch:
          </label>
          <select
            id="batch-selector"
            value={selectedBatchId}
            onChange={(e) => setSelectedBatchId(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
          >
            {batches.map((b) => (
              <option key={b.batch_id} value={b.batch_id}>
                {b.batch_name} ({b.timing})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[2.2fr_1fr] gap-7 items-start">
          {/* Center Column */}
          <section className="min-w-0">
            {activePage === "Attendance" && (
              <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">
                  {selectedBatchLabel} Students (Daily Attendance)
                </h2>

                {attData.rows.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Intha batch-la students illai. &apos;Updates&apos; page-la add pannunga.
                  </div>
                ) : (
                  <div>
                    <div className="mb-3">
                      <label className="block text-xs font-medium text-gray-600 mb-1">
                        Search student...
                      </label>
                      <input
                        type="text"
                        value={attSearch}
                        onChange={(e) => setAttSearch(e.target.value)}
                        placeholder="Name or ID"
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                      />
                    </div>

                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            <th className="px-3 py-2.5 font-medium">
                              Yesterday Attendance ({attData.yesterday_date})
                            </th>
                            <th className="px-3 py-2.5 font-medium">
                              Today Attendance ({attData.today_date})
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {filteredAttRows.map((row) => (
                            <tr key={row.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {row.student_code}
                              </td>
                              <td className="px-3 py-2 text-gray-900">
                                {row.student_name}
                              </td>
                              <td className="px-3 py-2 text-gray-500">
                                {row.yesterday_status}
                              </td>
                              <td className="px-3 py-2">
                                <select
                                  value={row.today_status}
                                  onChange={(e) => {
                                    const nextStatus = e.target.value as AttendanceStatus;
                                    setAttData((prev) => ({
                                      ...prev,
                                      rows: prev.rows.map((r) =>
                                        r.student_code === row.student_code
                                          ? { ...r, today_status: nextStatus }
                                          : r
                                      ),
                                    }));
                                  }}
                                  className="px-2.5 py-1.5 text-sm border border-gray-300 rounded-md bg-white"
                                >
                                  <option value="Present">Present</option>
                                  <option value="Online">Online</option>
                                  <option value="Absent">Absent</option>
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveAttendance}
                      className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      Save Grid Changes
                    </button>

                    {attSuccess && (
                      <div className="mt-3 p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800">
                        {attSuccess}
                      </div>
                    )}

                    <p className="mt-3 text-xs text-gray-500">
                      Total: {attCounts.total} Students &nbsp;|&nbsp; Present: {attCounts.p}{" "}
                      &nbsp;|&nbsp; Online: {attCounts.o} &nbsp;|&nbsp; Absent:{" "}
                      {attCounts.a}
                    </p>
                  </div>
                )}
              </div>
            )}

            {activePage === "Projects" && (
              <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">
                  {selectedBatchLabel} Students (Weekly Project Tracker)
                </h2>

                {projData.rows.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Intha batch-la students illai. &apos;Updates&apos; page-la add pannunga.
                  </div>
                ) : (
                  <div>
                    <div className="mb-3">
                      <label className="block text-xs font-medium text-gray-600 mb-1">
                        Search student...
                      </label>
                      <input
                        type="text"
                        value={projSearch}
                        onChange={(e) => setProjSearch(e.target.value)}
                        placeholder="Name or ID"
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                      />
                    </div>

                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            {projData.weeks.map((wk) => (
                              <th key={wk} className="px-3 py-2.5 font-medium">
                                {wk}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {filteredProjRows.map((row) => (
                            <tr key={row.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {row.student_code}
                              </td>
                              <td className="px-3 py-2 text-gray-900">
                                {row.student_name}
                              </td>
                              {projData.weeks.map((wk) => (
                                <td key={wk} className="px-3 py-2">
                                  <select
                                    value={row[wk] || "Not Started"}
                                    onChange={(e) => {
                                      const val = e.target.value as ProjectStatus;
                                      setProjData((prev) => ({
                                        ...prev,
                                        rows: prev.rows.map((r) =>
                                          r.student_code === row.student_code
                                            ? { ...r, [wk]: val }
                                            : r
                                        ),
                                      }));
                                    }}
                                    className="px-2.5 py-1.5 text-sm border border-gray-300 rounded-md bg-white"
                                  >
                                    <option value="Completed">Completed</option>
                                    <option value="In Progress">In Progress</option>
                                    <option value="Not Started">Not Started</option>
                                  </select>
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveProjects}
                      className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      Save Grid Changes
                    </button>

                    {projSuccess && (
                      <div className="mt-3 p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800">
                        {projSuccess}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activePage === "Updates" && (
              <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">
                  {selectedBatchLabel} (Manage Students &amp; Batches)
                </h2>

                <div className="mb-4 max-w-sm">
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Update Action:
                  </label>
                  <select
                    value={updateAction}
                    onChange={(e) => {
                      setUpdateAction(e.target.value as UpdateAction);
                      setUpdateSuccess(null);
                    }}
                    className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                  >
                    <option value="Add New Student">Add New Student</option>
                    <option value="Add New Batch">Add New Batch</option>
                    <option value="Edit Batch Name & Timing">
                      Edit Batch Name &amp; Timing
                    </option>
                    <option value="Edit Attendance">Edit Attendance</option>
                  </select>
                </div>

                {updateAction === "Add New Student" && (
                  <form
                    onSubmit={handleAddStudent}
                    className="p-4 border border-gray-200 rounded-lg space-y-4 bg-white"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Student ID
                        </label>
                        <input
                          type="text"
                          value={studentCode}
                          onChange={(e) => setStudentCode(e.target.value)}
                          placeholder="STU111"
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Student Name
                        </label>
                        <input
                          type="text"
                          value={studentName}
                          onChange={(e) => setStudentName(e.target.value)}
                          placeholder="Enter full name"
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Batch
                        </label>
                        <select
                          value={studentTargetBatchId}
                          onChange={(e) => setStudentTargetBatchId(Number(e.target.value))}
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                        >
                          {batches.map((b) => (
                            <option key={b.batch_id} value={b.batch_id}>
                              {b.batch_name} ({b.timing})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      Add Student
                    </button>
                  </form>
                )}

                {updateAction === "Add New Batch" && (
                  <form
                    onSubmit={handleAddBatch}
                    className="p-4 border border-gray-200 rounded-lg space-y-4 bg-white"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Batch Name
                        </label>
                        <input
                          type="text"
                          value={newBatchName}
                          onChange={(e) => setNewBatchName(e.target.value)}
                          placeholder="Batch 4"
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Timing
                        </label>
                        <input
                          type="text"
                          value={newBatchTiming}
                          onChange={(e) => setNewBatchTiming(e.target.value)}
                          placeholder="4:30 PM"
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      Save Batch
                    </button>
                  </form>
                )}

                {updateAction === "Edit Batch Name & Timing" && (
                  <form
                    onSubmit={handleEditBatch}
                    className="p-4 border border-gray-200 rounded-lg space-y-4 bg-white"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Batch Name
                        </label>
                        <input
                          type="text"
                          value={editBatchName}
                          onChange={(e) => setEditBatchName(e.target.value)}
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Timing
                        </label>
                        <input
                          type="text"
                          value={editBatchTiming}
                          onChange={(e) => setEditBatchTiming(e.target.value)}
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      Update Batch
                    </button>
                  </form>
                )}

                {updateAction === "Edit Attendance" && (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Today&apos;s attendance-a edit panna &apos;Attendance&apos; page-la dropdown
                    maathi Save Grid Changes click pannunga.
                  </div>
                )}

                {updateSuccess && (
                  <div className="mt-3 p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800">
                    {updateSuccess}
                  </div>
                )}
              </div>
            )}

            {activePage === "Attendance Report" && (
              <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">
                  {selectedBatchLabel} (Attendance Report &amp; Summary)
                </h2>

                {attReport.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Attendance report data illai.
                  </div>
                ) : (
                  <div>
                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            <th className="px-3 py-2.5 font-medium">Total Days</th>
                            <th className="px-3 py-2.5 font-medium">Present</th>
                            <th className="px-3 py-2.5 font-medium">Online</th>
                            <th className="px-3 py-2.5 font-medium">Absent</th>
                            <th className="px-3 py-2.5 font-medium">Attendance %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {attReport.map((r) => (
                            <tr key={r.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {r.student_code}
                              </td>
                              <td className="px-3 py-2 text-gray-900">{r.student_name}</td>
                              <td className="px-3 py-2">{r.total_days}</td>
                              <td className="px-3 py-2">{r.present_count}</td>
                              <td className="px-3 py-2">{r.online_count}</td>
                              <td className="px-3 py-2">{r.absent_count}</td>
                              <td className="px-3 py-2 font-medium">{r.attendance_pct}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv("attendance_report.csv", toCsv(attReport))
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Export CSV
                    </button>
                  </div>
                )}
              </div>
            )}

            {activePage === "Project Report" && (
              <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">
                  {selectedBatchLabel} (Project Report &amp; Summary)
                </h2>

                {projReport.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Project report data illai.
                  </div>
                ) : (
                  <div>
                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            <th className="px-3 py-2.5 font-medium">Week 1</th>
                            <th className="px-3 py-2.5 font-medium">Week 2</th>
                            <th className="px-3 py-2.5 font-medium">Week 3</th>
                            <th className="px-3 py-2.5 font-medium">Completed</th>
                            <th className="px-3 py-2.5 font-medium">Completion %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {projReport.map((r) => (
                            <tr key={r.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {r.student_code}
                              </td>
                              <td className="px-3 py-2 text-gray-900">{r.student_name}</td>
                              <td className="px-3 py-2">{r["Week 1"]}</td>
                              <td className="px-3 py-2">{r["Week 2"]}</td>
                              <td className="px-3 py-2">{r["Week 3"]}</td>
                              <td className="px-3 py-2">{r.completed_count}</td>
                              <td className="px-3 py-2 font-medium">{r.completion_pct}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv("project_report.csv", toCsv(projReport))
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Export CSV
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Right Column: AI Voice & Chat Assistant */}
          <ChatPanel
            selectedBatchId={selectedBatchId}
            onNavigate={(page) => setActivePage(page)}
            onSwitchBatch={(batchId) => setSelectedBatchId(batchId)}
            onDataMutated={triggerRefresh}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
