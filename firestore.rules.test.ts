/**
 * Dirty Dozen security rule verification payloads for Firestore security rules.
 * Covers uploadedFiles, user private PII, synced records, dailyTasks, taskCompletions, and ragKeywords.
 */

export interface DirtyPayloadCase {
  name: string;
  collectionPath: string;
  operation: "create" | "update" | "get" | "list" | "delete";
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: "PERMISSION_DENIED";
}

export const DIRTY_DOZEN_CASES: DirtyPayloadCase[] = [
  {
    name: "1. Unauthenticated write on uploadedFiles",
    collectionPath: "uploadedFiles/file_001",
    operation: "create",
    auth: null,
    payload: { ownerId: "userA", fileName: "report.pdf" },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "2. Unverified email write attempt on dailyTasks",
    collectionPath: "users/userA/dailyTasks/task_001",
    operation: "create",
    auth: { uid: "userA", email_verified: false },
    payload: {
      ownerId: "userA",
      taskId: "task_001",
      batchId: 1,
      taskDate: "2026-12-17",
      title: "RAG Task",
      notes: "Build pipeline",
      keywords: ["rag"],
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "3. Owner spoofing on attendanceRecords",
    collectionPath: "users/userA/attendanceRecords/rec_001",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userB",
      studentCode: "STU101",
      batchId: 1,
      attDate: "2026-12-17",
      attStatus: "Present",
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "4. Shadow / ghost field injection on dailyTasks",
    collectionPath: "users/userA/dailyTasks/task_002",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userA",
      taskId: "task_002",
      batchId: 1,
      taskDate: "2026-12-17",
      title: "SQL Task",
      notes: "Write joins",
      keywords: ["sql"],
      isAdmin: true,
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "5. Document ID poisoning on students",
    collectionPath: `users/userA/students/${"bad$id_".repeat(30)}`,
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: { ownerId: "userA" },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "6. Oversized notes string (>2000 chars) on dailyTasks",
    collectionPath: "users/userA/dailyTasks/task_003",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userA",
      taskId: "task_003",
      batchId: 1,
      taskDate: "2026-12-17",
      title: "Long Notes",
      notes: "x".repeat(2050),
      keywords: ["task"],
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "7. Non-HTTPS/unsafe javascript: downloadUrl injection on dailyTasks",
    collectionPath: "users/userA/dailyTasks/task_004",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userA",
      taskId: "task_004",
      batchId: 1,
      taskDate: "2026-12-17",
      title: "XSS URL Test",
      notes: "Read attachment",
      downloadUrl: "javascript:alert(1)",
      keywords: ["xss"],
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "8. Cross-user storagePath hijacking on uploadedFiles",
    collectionPath: "uploadedFiles/file_008",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userA",
      uploaderName: "User A",
      fileName: "report.pdf",
      storagePath: "uploads/userB/report.pdf",
      downloadUrl: "https://firebasestorage.googleapis.com/v0/b/x/o/report.pdf",
      contentType: "application/pdf",
      sizeBytes: 1024,
      category: "Daily Tasks",
      batchId: 1,
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "9. Forged client createdAt timestamp on taskCompletions",
    collectionPath: "users/userA/taskCompletions/tc_001",
    operation: "create",
    auth: { uid: "userA", email_verified: true },
    payload: {
      ownerId: "userA",
      taskId: "task_001",
      studentCode: "STU101",
      batchId: 1,
      status: "Completed",
      createdAt: "2020-01-01T00:00:00Z",
    },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "10. Cross-user read on private profile & ragKeywords",
    collectionPath: "users/userA/ragKeywords",
    operation: "list",
    auth: { uid: "userB", email_verified: true },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "11. Unscoped list scraping on uploadedFiles",
    collectionPath: "uploadedFiles",
    operation: "list",
    auth: { uid: "userB", email_verified: true },
    expected: "PERMISSION_DENIED",
  },
  {
    name: "12. Enum & immutable field poisoning on taskCompletions update",
    collectionPath: "users/userA/taskCompletions/tc_001",
    operation: "update",
    auth: { uid: "userA", email_verified: true },
    payload: {
      taskId: "tampered_task",
      status: "Hacked",
    },
    expected: "PERMISSION_DENIED",
  },
];
