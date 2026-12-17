import React, { useEffect, useRef, useState } from "react";
import { reload, sendEmailVerification, type User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from "firebase/firestore";
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
  type UploadTask,
} from "firebase/storage";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  FolderUp,
  Loader2,
  LogIn,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { Batch } from "../types";
import {
  OperationType,
  db,
  firebaseProjectId,
  firebaseStorageBucket,
  handleFirestoreError,
  storage,
  syncUserProfileDocs,
} from "../firebase";

const FILE_CATEGORIES = [
  "Project Deliverables",
  "Daily Tasks",
  "Student Submissions",
  "Attendance Sheets",
  "Course Resources",
] as const;

type FileCategory = (typeof FILE_CATEGORIES)[number];

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB (matches storage.rules & firestore.rules)

interface UploadedFileRecord {
  id: string;
  ownerId: string;
  uploaderName: string;
  fileName: string;
  storagePath: string;
  downloadUrl: string;
  contentType: string;
  sizeBytes: number;
  category: FileCategory;
  batchId: number;
  notes?: string;
  createdAt?: Timestamp | null;
}

interface FirebaseFilesPanelProps {
  authReady: boolean;
  user: User | null;
  batches: Batch[];
  selectedBatchId: number;
  onOpenAuth: (mode: "signin" | "signup") => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const FirebaseFilesPanel: React.FC<FirebaseFilesPanelProps> = ({
  authReady,
  user,
  batches,
  selectedBatchId,
  onOpenAuth,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [category, setCategory] = useState<FileCategory>("Project Deliverables");
  const [targetBatchId, setTargetBatchId] = useState<number>(selectedBatchId);
  const [notes, setNotes] = useState("");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const [files, setFiles] = useState<UploadedFileRecord[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [checkingVerify, setCheckingVerify] = useState(false);
  const [asyncError, setAsyncError] = useState<Error | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeUploadTaskRef = useRef<UploadTask | null>(null);

  if (asyncError) {
    throw asyncError;
  }

  useEffect(() => {
    setTargetBatchId(selectedBatchId);
  }, [selectedBatchId]);

  useEffect(() => {
    if (!authReady || !user?.uid) {
      setFiles([]);
      setFilesLoading(false);
      return;
    }

    setFilesLoading(true);
    const collectionPath = "uploadedFiles";
    const filesQuery = query(
      collection(db, collectionPath),
      where("ownerId", "==", user.uid),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      filesQuery,
      (snapshot) => {
        const list: UploadedFileRecord[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<UploadedFileRecord, "id">),
        }));
        list.sort((a, b) => {
          const tA = a.createdAt?.toMillis?.() ?? 0;
          const tB = b.createdAt?.toMillis?.() ?? 0;
          return tB - tA;
        });
        setFiles(list);
        setFilesLoading(false);
      },
      (error) => {
        setFilesLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, collectionPath);
        } catch (wrapped) {
          setAsyncError(wrapped as Error);
        }
      }
    );

    return unsubscribe;
  }, [authReady, user?.uid]);

  const handleResendVerification = async () => {
    if (!user) return;
    setVerifyMsg(null);
    try {
      await sendEmailVerification(user);
      setVerifyMsg(`Verification email sent to ${user.email}. Check your inbox, then click Refresh Status.`);
    } catch (err: unknown) {
      setVerifyMsg(
        err instanceof Error ? err.message : "Could not send verification email right now."
      );
    }
  };

  const handleRefreshVerification = async () => {
    if (!user) return;
    setCheckingVerify(true);
    setVerifyMsg(null);
    try {
      await reload(user);
      await user.getIdToken(true);
      if (user.emailVerified) {
        await syncUserProfileDocs(user);
        setVerifyMsg("Email verified! You can now upload and manage files.");
      } else {
        setVerifyMsg("Email is still unverified. Click the link in your inbox first.");
      }
    } catch (err: unknown) {
      setVerifyMsg(err instanceof Error ? err.message : "Failed to refresh verification status.");
    } finally {
      setCheckingVerify(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    setUploadSuccess(null);
    const chosen = e.target.files?.[0] || null;
    if (!chosen) {
      setSelectedFile(null);
      return;
    }
    if (chosen.size <= 0) {
      setUploadError("Selected file is empty.");
      setSelectedFile(null);
      return;
    }
    if (chosen.size > MAX_FILE_SIZE_BYTES) {
      setUploadError("File exceeds the 25 MB limit.");
      setSelectedFile(null);
      return;
    }
    setSelectedFile(chosen);
  };

  const handleCancelUpload = () => {
    if (activeUploadTaskRef.current) {
      activeUploadTaskRef.current.cancel();
      activeUploadTaskRef.current = null;
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    setUploadSuccess(null);

    if (!user) {
      onOpenAuth("signin");
      return;
    }
    if (!user.emailVerified) {
      setUploadError("Please verify your email address before saving uploaded files.");
      return;
    }
    if (!selectedFile) {
      setUploadError("Please select a file to upload.");
      return;
    }

    const fileId = `file_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const safeFileName = selectedFile.name.replace(/[^\w.\-() ]+/g, "_").slice(0, 140);
    const storagePath = `uploads/${user.uid}/${fileId}_${safeFileName}`;
    const storageRef = ref(storage, storagePath);
    const contentType = selectedFile.type || "application/octet-stream";

    setIsUploading(true);
    setUploadProgress(0);

    const uploadTask = uploadBytesResumable(storageRef, selectedFile, {
      contentType,
    });
    activeUploadTaskRef.current = uploadTask;

    uploadTask.on(
      "state_changed",
      (snapshot) => {
        if (snapshot.totalBytes > 0) {
          const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
          setUploadProgress(pct);
        }
      },
      (err) => {
        activeUploadTaskRef.current = null;
        setIsUploading(false);
        setUploadProgress(null);
        const code = (err as { code?: string })?.code || "";
        if (code === "storage/canceled") {
          setUploadError("Upload canceled.");
        } else if (code === "storage/unauthorized") {
          setUploadError(
            `Firebase Storage permission denied. Ensure Firebase Storage is initialized and storage.rules allows uploads/${user.uid} in project ${firebaseProjectId}.`
          );
        } else {
          setUploadError(
            `Firebase Storage error (${code || "unknown"}): ${err.message}. Verify Storage bucket "${firebaseStorageBucket}" is enabled in Firebase Console.`
          );
        }
      },
      async () => {
        try {
          const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
          const docPath = `uploadedFiles/${fileId}`;
          const uploaderName = (
            user.displayName ||
            user.email?.split("@")[0] ||
            "Authenticated User"
          )
            .trim()
            .slice(0, 100);

          const payload: Record<string, unknown> = {
            ownerId: user.uid,
            uploaderName,
            fileName: selectedFile.name.slice(0, 200),
            storagePath: storagePath.slice(0, 400),
            downloadUrl,
            contentType: contentType.slice(0, 150),
            sizeBytes: selectedFile.size,
            category,
            batchId: Number(targetBatchId) || 1,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };

          const trimmedNotes = notes.trim().slice(0, 300);
          if (trimmedNotes) {
            payload.notes = trimmedNotes;
          }

          try {
            await setDoc(doc(db, "uploadedFiles", fileId), payload);
          } catch (fsErr) {
            handleFirestoreError(fsErr, OperationType.CREATE, docPath);
          }

          setUploadSuccess(`Uploaded "${selectedFile.name}" to Firebase Storage!`);
          setSelectedFile(null);
          setNotes("");
          if (fileInputRef.current) {
            fileInputRef.current.value = "";
          }
        } catch (err: unknown) {
          if (err instanceof Error && err.message.startsWith("{")) {
            setAsyncError(err);
          } else {
            setUploadError(
              err instanceof Error ? err.message : "Failed to save uploaded file metadata."
            );
          }
        } finally {
          activeUploadTaskRef.current = null;
          setIsUploading(false);
          setUploadProgress(null);
        }
      }
    );
  };

  const handleDeleteFile = async (item: UploadedFileRecord) => {
    if (!user || deletingId) return;
    setDeletingId(item.id);
    setUploadError(null);
    setUploadSuccess(null);

    try {
      try {
        await deleteObject(ref(storage, item.storagePath));
      } catch (storageErr: unknown) {
        const code = (storageErr as { code?: string })?.code || "";
        if (code !== "storage/object-not-found") {
          throw storageErr;
        }
      }

      const docPath = `uploadedFiles/${item.id}`;
      try {
        await deleteDoc(doc(db, "uploadedFiles", item.id));
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.DELETE, docPath);
      }
      setUploadSuccess(`Deleted "${item.fileName}".`);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith("{")) {
        setAsyncError(err);
      } else {
        setUploadError(
          err instanceof Error ? err.message : "Failed to delete file from Firebase Storage."
        );
      }
    } finally {
      setDeletingId(null);
    }
  };

  if (!authReady) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-gray-500 gap-2">
        <Loader2 className="w-4 h-4 animate-spin" />
        Checking authentication state...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-6 p-6 rounded-xl border border-gray-200 bg-gray-50/60 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto">
          <FolderUp className="w-6 h-6 text-[#ff4b4b]" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Firebase Storage File Uploads
          </h2>
          <p className="text-sm text-gray-600 mt-1">
            Sign in or create an account with Email &amp; Password to upload project deliverables, student submissions, and attendance sheets.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => onOpenAuth("signin")}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#ff4b4b] text-white text-sm font-medium hover:bg-[#e03e3e]"
          >
            <LogIn className="w-4 h-4" />
            Sign In
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth("signup")}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-gray-300 text-gray-800 text-sm font-medium hover:bg-gray-50"
          >
            Create Account
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Firebase Storage File Uploads
          </h2>
          <p className="text-xs text-gray-500">
            Bucket: <span className="font-mono">{firebaseStorageBucket}</span> • Signed in as{" "}
            <span className="font-medium text-gray-700">{user.email}</span>
          </p>
        </div>
      </div>

      {!user.emailVerified && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
          <div className="flex items-start gap-2 text-amber-900 text-sm font-medium">
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
            <span>
              Verify your email ({user.email}) to unlock secure Firestore &amp; Storage uploads.
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleResendVerification()}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-700"
            >
              Resend Verification Email
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshVerification()}
              disabled={checkingVerify}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingVerify ? "animate-spin" : ""}`} />
              I&apos;ve Verified — Refresh
            </button>
          </div>
          {verifyMsg && <p className="text-xs text-amber-900">{verifyMsg}</p>}
        </div>
      )}

      {/* Upload Form */}
      <form
        onSubmit={handleUploadSubmit}
        className="p-4 border border-gray-200 rounded-xl bg-gray-50/50 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Category
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as FileCategory)}
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
            >
              {FILE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Batch
            </label>
            <select
              value={targetBatchId}
              onChange={(e) => setTargetBatchId(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
            >
              {batches.map((b) => (
                <option key={b.batch_id} value={b.batch_id}>
                  {b.batch_name} ({b.timing})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={300}
              placeholder="e.g., Week 2 submission PDF"
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <label className="flex-1 flex items-center gap-3 px-4 py-3 rounded-lg border-2 border-dashed border-gray-300 bg-white hover:border-[#ff4b4b] cursor-pointer transition-colors">
            <UploadCloud className="w-5 h-5 text-[#ff4b4b] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-gray-800 truncate">
                {selectedFile ? selectedFile.name : "Choose a file to upload (max 25 MB)"}
              </div>
              <div className="text-xs text-gray-500">
                {selectedFile
                  ? `${formatBytes(selectedFile.size)} • ${selectedFile.type || "file"}`
                  : "PDF, ZIP, images, CSV, DOCX, or any project file"}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>

          {isUploading ? (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="px-4 py-2.5 rounded-lg bg-gray-800 text-white text-sm font-medium hover:bg-gray-900"
            >
              Cancel ({uploadProgress ?? 0}%)
            </button>
          ) : (
            <button
              type="submit"
              disabled={!selectedFile || !user.emailVerified}
              className="px-5 py-2.5 rounded-lg bg-[#ff4b4b] text-white text-sm font-medium hover:bg-[#e03e3e] transition-colors disabled:opacity-50"
            >
              Upload to Storage
            </button>
          )}
        </div>

        {uploadProgress !== null && (
          <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
            <div
              className="bg-[#ff4b4b] h-2 transition-all duration-200"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        )}

        {uploadError && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {uploadError}
          </div>
        )}

        {uploadSuccess && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{uploadSuccess}</span>
          </div>
        )}
      </form>

      {/* Files Table */}
      <div className="border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-800">
            Your Uploaded Files ({files.length})
          </span>
        </div>

        {filesLoading ? (
          <div className="p-6 text-center text-sm text-gray-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading uploaded files...
          </div>
        ) : files.length === 0 ? (
          <div className="p-6 text-center text-sm text-gray-500">
            No files uploaded yet. Select a file above to upload directly to Firebase Storage.
          </div>
        ) : (
          <div className="divide-y divide-gray-200">
            {files.map((item) => {
              const batchName =
                batches.find((b) => b.batch_id === item.batchId)?.batch_name ||
                `Batch ${item.batchId}`;
              return (
                <div
                  key={item.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-gray-50/70"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="p-2 rounded-lg bg-rose-50 text-[#ff4b4b] shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-gray-900 truncate">
                        {item.fileName}
                      </div>
                      <div className="text-xs text-gray-500 flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
                        <span>{item.category}</span>
                        <span>•</span>
                        <span>{batchName}</span>
                        <span>•</span>
                        <span>{formatBytes(item.sizeBytes)}</span>
                      </div>
                      {item.notes && (
                        <p className="text-xs text-gray-600 mt-1">{item.notes}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={item.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-gray-300 text-gray-800 hover:bg-gray-50"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleDeleteFile(item)}
                      disabled={deletingId === item.id}
                      aria-label={`Delete ${item.fileName}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {deletingId === item.id ? "Deleting..." : "Delete"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
