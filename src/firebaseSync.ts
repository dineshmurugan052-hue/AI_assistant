import type { User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from "firebase/firestore";
import { OperationType, db, handleFirestoreError } from "./firebase";
import type {
  Batch,
  DailyTask,
  RagKeywordEntry,
  TaskCompletionStatus,
} from "./types";

interface WorkspaceSnapshot {
  batches: Batch[];
  students: Array<{
    student_code: string;
    student_name: string;
    batch_id: number;
    status: string;
  }>;
  attendance: Array<{
    student_code: string;
    batch_id: number;
    att_date: string;
    att_status: string;
  }>;
  weeklyProjects: Array<{
    student_code: string;
    batch_id: number;
    week_label: string;
    proj_status: string;
  }>;
  dailyTasks: DailyTask[];
  taskCompletions: Array<{
    task_id: string;
    student_code: string;
    batch_id: number;
    status: TaskCompletionStatus;
    updated_at: string;
  }>;
  ragKeywords: RagKeywordEntry[];
}

function toSafeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (cleaned || "doc").slice(0, 120);
}

const existingDocPaths = new Set<string>();
const syncedDigestMap = new Map<string, string>();
let syncInFlight: Promise<void> | null = null;

function hashPayload(obj: unknown): string {
  return JSON.stringify(obj);
}

async function commitBatchedOps(
  ops: Array<(batch: ReturnType<typeof writeBatch>) => void>
): Promise<void> {
  if (ops.length === 0) return;
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const fn of chunk) {
      fn(batch);
    }
    await batch.commit();
  }
}

export async function hydrateFromFirestore(user: User | null): Promise<boolean> {
  if (!user?.uid || !user.emailVerified) return false;
  const uid = user.uid;

  try {
    const loadCol = async <T extends Record<string, unknown>>(colName: string) => {
      const colPath = `users/${uid}/${colName}`;
      try {
        const q = query(
          collection(db, "users", uid, colName),
          where("ownerId", "==", uid),
          limit(200)
        );
        const snap = await getDocs(q);
        return snap.docs.map((d) => {
          const fullPath = `${colPath}/${d.id}`;
          existingDocPaths.add(fullPath);
          return { id: d.id, data: d.data() as T };
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, colPath);
      }
    };

    const [
      batchDocs,
      studentDocs,
      attDocs,
      projDocs,
      taskDocs,
      compDocs,
    ] = await Promise.all([
      loadCol("batches"),
      loadCol("students"),
      loadCol("attendanceRecords"),
      loadCol("projectRecords"),
      loadCol("dailyTasks"),
      loadCol("taskCompletions"),
    ]);

    if (studentDocs.length === 0 && taskDocs.length === 0 && batchDocs.length === 0) {
      // First-time user in Firestore: push initial workspace data & RAG keywords up
      await syncWorkspaceToFirestore(user);
      return false;
    }

    const payload: Record<string, unknown> = {};
    if (batchDocs.length > 0) {
      payload.batches = batchDocs.map(({ data }) => ({
        batch_id: Number(data.batchId),
        batch_name: String(data.batchName),
        timing: String(data.timing),
      }));
    }
    if (studentDocs.length > 0) {
      payload.students = studentDocs.map(({ data }) => ({
        student_code: String(data.studentCode),
        student_name: String(data.studentName),
        batch_id: Number(data.batchId),
        status: String(data.status || "Active"),
      }));
    }
    if (attDocs.length > 0) {
      payload.attendance = attDocs.map(({ data }) => ({
        student_code: String(data.studentCode),
        batch_id: Number(data.batchId),
        att_date: String(data.attDate),
        att_status: String(data.attStatus),
      }));
    }
    if (projDocs.length > 0) {
      payload.weeklyProjects = projDocs.map(({ data }) => ({
        student_code: String(data.studentCode),
        batch_id: Number(data.batchId),
        week_label: String(data.weekLabel),
        proj_status: String(data.projStatus),
      }));
    }
    if (taskDocs.length > 0) {
      payload.dailyTasks = taskDocs.map(({ data }) => ({
        task_id: String(data.taskId),
        batch_id: Number(data.batchId),
        task_date: String(data.taskDate),
        title: String(data.title),
        notes: String(data.notes || ""),
        ...(data.fileName ? { file_name: String(data.fileName) } : {}),
        ...(data.downloadUrl ? { download_url: String(data.downloadUrl) } : {}),
        ...(data.storagePath ? { storage_path: String(data.storagePath) } : {}),
        ...(data.contentType ? { content_type: String(data.contentType) } : {}),
        ...(typeof data.sizeBytes === "number" ? { size_bytes: data.sizeBytes } : {}),
        keywords: Array.isArray(data.keywords) ? data.keywords.map(String) : ["task"],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }));
    }
    if (compDocs.length > 0) {
      payload.taskCompletions = compDocs.map(({ data }) => ({
        task_id: String(data.taskId),
        student_code: String(data.studentCode),
        batch_id: Number(data.batchId),
        status: String(data.status),
        updated_at: new Date().toISOString(),
      }));
    }

    const syncRes = await fetch("/api/workspace/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return syncRes.ok;
  } catch (err) {
    console.warn("Firestore hydration skipped:", err);
    return false;
  }
}

export async function syncWorkspaceToFirestore(user: User | null): Promise<void> {
  if (!user?.uid || !user.emailVerified) return;
  if (syncInFlight) return syncInFlight;

  const uid = user.uid;
  syncInFlight = (async () => {
    try {
      const resp = await fetch("/api/workspace/export");
      if (!resp.ok) return;
      const snap: WorkspaceSnapshot = await resp.json();

      const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

      const queueUpsert = (
        colName: string,
        docIdRaw: string,
        createData: Record<string, unknown>,
        updateData: Record<string, unknown>
      ) => {
        const safeId = toSafeDocId(docIdRaw);
        const fullPath = `users/${uid}/${colName}/${safeId}`;
        const digest = hashPayload(updateData);
        if (syncedDigestMap.get(fullPath) === digest) return;

        const docRef = doc(db, "users", uid, colName, safeId);
        if (existingDocPaths.has(fullPath)) {
          ops.push((b) =>
            b.update(docRef, {
              ...updateData,
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          ops.push((b) =>
            b.set(docRef, {
              ...createData,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
          existingDocPaths.add(fullPath);
        }
        syncedDigestMap.set(fullPath, digest);
      };

      for (const b of snap.batches) {
        queueUpsert(
          "batches",
          `batch_${b.batch_id}`,
          {
            ownerId: uid,
            batchId: b.batch_id,
            batchName: b.batch_name.slice(0, 100),
            timing: b.timing.slice(0, 60),
          },
          {
            batchName: b.batch_name.slice(0, 100),
            timing: b.timing.slice(0, 60),
          }
        );
      }

      for (const st of snap.students) {
        queueUpsert(
          "students",
          st.student_code,
          {
            ownerId: uid,
            studentCode: st.student_code.slice(0, 40),
            studentName: st.student_name.slice(0, 120),
            batchId: st.batch_id,
            status: (st.status || "Active").slice(0, 30),
          },
          {
            studentName: st.student_name.slice(0, 120),
            batchId: st.batch_id,
            status: (st.status || "Active").slice(0, 30),
          }
        );
      }

      for (const att of snap.attendance) {
        queueUpsert(
          "attendanceRecords",
          `${att.student_code}_${att.att_date}`,
          {
            ownerId: uid,
            studentCode: att.student_code.slice(0, 40),
            batchId: att.batch_id,
            attDate: att.att_date.slice(0, 20),
            attStatus: att.att_status,
          },
          {
            batchId: att.batch_id,
            attStatus: att.att_status,
          }
        );
      }

      for (const proj of snap.weeklyProjects) {
        queueUpsert(
          "projectRecords",
          `${proj.student_code}_${proj.week_label}`,
          {
            ownerId: uid,
            studentCode: proj.student_code.slice(0, 40),
            batchId: proj.batch_id,
            weekLabel: proj.week_label.slice(0, 120),
            projStatus: proj.proj_status,
          },
          {
            batchId: proj.batch_id,
            projStatus: proj.proj_status,
          }
        );
      }

      for (const task of snap.dailyTasks) {
        const cleanKeywords = (task.keywords || ["task"])
          .map((k) => k.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 25);
        const mutableFields: Record<string, unknown> = {
          batchId: task.batch_id,
          taskDate: task.task_date.slice(0, 20),
          title: task.title.slice(0, 160),
          notes: (task.notes || "").slice(0, 2000),
          keywords: cleanKeywords,
        };
        if (task.file_name) mutableFields.fileName = task.file_name.slice(0, 200);
        if (task.download_url) mutableFields.downloadUrl = task.download_url.slice(0, 2000);
        if (task.storage_path) mutableFields.storagePath = task.storage_path.slice(0, 400);
        if (task.content_type) mutableFields.contentType = task.content_type.slice(0, 150);
        if (typeof task.size_bytes === "number") mutableFields.sizeBytes = task.size_bytes;

        queueUpsert(
          "dailyTasks",
          task.task_id,
          {
            ownerId: uid,
            taskId: toSafeDocId(task.task_id).slice(0, 80),
            ...mutableFields,
          },
          mutableFields
        );
      }

      for (const tc of snap.taskCompletions) {
        queueUpsert(
          "taskCompletions",
          `${tc.task_id}_${tc.student_code}`,
          {
            ownerId: uid,
            taskId: toSafeDocId(tc.task_id).slice(0, 80),
            studentCode: tc.student_code.slice(0, 40),
            batchId: tc.batch_id,
            status: tc.status,
          },
          {
            batchId: tc.batch_id,
            status: tc.status,
          }
        );
      }

      for (const rk of snap.ragKeywords) {
        const cleanKeywords = (rk.keywords && rk.keywords.length > 0 ? rk.keywords : [rk.entity_type])
          .map((k) => k.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 25);
        if (cleanKeywords.length === 0) cleanKeywords.push("record");

        const mutableFields = {
          batchId: rk.batch_id,
          title: rk.title.slice(0, 200),
          content: rk.content.slice(0, 2000),
          keywords: cleanKeywords,
        };
        queueUpsert(
          "ragKeywords",
          rk.id,
          {
            ownerId: uid,
            entityType: rk.entity_type,
            entityId: rk.entity_id.slice(0, 120),
            ...mutableFields,
          },
          mutableFields
        );
      }

      await commitBatchedOps(ops);
    } catch (err) {
      console.warn("Background Firestore sync warning:", err);
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

export async function deleteFirestoreRecord(
  user: User | null,
  colName: "students" | "dailyTasks",
  docIdRaw: string
): Promise<void> {
  if (!user?.uid || !user.emailVerified) return;
  const safeId = toSafeDocId(docIdRaw);
  const fullPath = `users/${user.uid}/${colName}/${safeId}`;
  try {
    await deleteDoc(doc(db, "users", user.uid, colName, safeId));
    existingDocPaths.delete(fullPath);
    syncedDigestMap.delete(fullPath);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, fullPath);
  }
}
