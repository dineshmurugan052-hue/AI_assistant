import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  ExternalLink,
  FileText,
  FolderPlus,
  LogIn,
  LogOut,
  MoreVertical,
  Paperclip,
  Pencil,
  Plus,
  Settings,
  Trash2,
  UploadCloud,
  UserPlus,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  AttendanceGridResponse,
  AttendanceReportRow,
  AttendanceStatus,
  Batch,
  ChatMessage,
  DailyTask,
  DashboardSummary,
  NavPage,
  ProjectGridResponse,
  ProjectReportRow,
  ProjectStatus,
  StudentDetail,
  TaskCompletionStatus,
  TaskGridResponse,
} from "./types";
import { AuthModal } from "./components/AuthModal";
import { ChatPanel } from "./components/ChatPanel";
import { FirebaseFilesPanel } from "./components/FirebaseFilesPanel";
import {
  RobotExpression,
  RobotFlightStage,
  RobotMascot,
} from "./components/RobotMascot";
import { StudentAnalyticsModal } from "./components/StudentAnalyticsModal";
import {
  OperationType,
  auth,
  db,
  handleFirestoreError,
  storage,
  syncUserProfileDocs,
} from "./firebase";
import {
  deleteFirestoreRecord,
  hydrateFromFirestore,
  syncWorkspaceToFirestore,
} from "./firebaseSync";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const NAV_ITEMS: NavPage[] = [
  "Attendance",
  "Projects",
  "Tasks",
  "Attendance Report",
  "Project Report",
  "Files",
];

type AttendanceFilter = "All" | "Present" | "Online" | "Absent" | "At Risk";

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

function statusBadgeClass(status: string): string {
  if (status === "Present" || status === "Completed") {
    return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }
  if (status === "Online" || status === "In Progress") {
    return "bg-amber-50 text-amber-700 border-amber-200";
  }
  return "bg-rose-50 text-rose-700 border-rose-200";
}

export function App() {
  const [activePage, setActivePage] = useState<NavPage>("Attendance");
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<"signin" | "signup" | null>(
    null
  );
  const [batches, setBatches] = useState<Batch[]>([
    { batch_id: 1, batch_name: "Batch 1", timing: "10:30 AM" },
    { batch_id: 2, batch_name: "Batch 2", timing: "12:00 PM" },
    { batch_id: 3, batch_name: "Batch 3", timing: "3:00 PM" },
  ]);
  const [selectedBatchId, setSelectedBatchId] = useState<number>(1);
  const [refreshTick, setRefreshTick] = useState(0);

  const hydratedUidRef = useRef<string | null>(null);
  const authUserRef = useRef<User | null>(null);

  useEffect(() => {
    authUserRef.current = authUser;
  }, [authUser]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      authUserRef.current = user;
      setAuthUser(user);
      setAuthReady(true);
      if (user && user.emailVerified) {
        void syncUserProfileDocs(user).catch((err) => {
          console.error("Failed to sync user profile:", err);
        });
        if (hydratedUidRef.current !== user.uid) {
          hydratedUidRef.current = user.uid;
          void hydrateFromFirestore(user).then((didHydrate) => {
            if (didHydrate) {
              setRefreshTick((t) => t + 1);
            }
          });
        }
      } else if (!user) {
        hydratedUidRef.current = null;
      }
    });
    return unsubscribe;
  }, []);

  // Dashboard Summary
  const [summary, setSummary] = useState<DashboardSummary>({
    total_students: 0,
    present_or_online_today: 0,
    avg_attendance_pct: 0,
    at_risk_count: 0,
    at_risk_names: [],
    avg_project_pct: 0,
    total_all_students: 10,
  });

  // Attendance state
  const [attData, setAttData] = useState<AttendanceGridResponse>({
    yesterday_date: "",
    today_date: "",
    rows: [],
  });
  const [attSearch, setAttSearch] = useState("");
  const [attFilter, setAttFilter] = useState<AttendanceFilter>("All");
  const [attSuccess, setAttSuccess] = useState<string | null>(null);

  // Projects state
  const [projData, setProjData] = useState<ProjectGridResponse>({
    weeks: [],
    rows: [],
  });
  const [projSearch, setProjSearch] = useState("");
  const [projSuccess, setProjSuccess] = useState<string | null>(null);
  const [showAddProjectForm, setShowAddProjectForm] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState("");

  // Daily Tasks & Student/Batch management state
  const [taskGrid, setTaskGrid] = useState<TaskGridResponse>({
    tasks: [],
    rows: [],
  });
  const [taskSearch, setTaskSearch] = useState("");
  const [taskSuccess, setTaskSuccess] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskDate, setTaskDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [taskTitle, setTaskTitle] = useState("");
  const [taskNotes, setTaskNotes] = useState("");
  const [taskFile, setTaskFile] = useState<File | null>(null);
  const [existingTaskFile, setExistingTaskFile] = useState<{
    file_name?: string;
    download_url?: string;
    storage_path?: string;
    content_type?: string;
    size_bytes?: number;
  } | null>(null);
  const [isSavingTask, setIsSavingTask] = useState(false);
  const [showGuidelines, setShowGuidelines] = useState(false);
  const taskFileInputRef = useRef<HTMLInputElement | null>(null);

  const [studentCode, setStudentCode] = useState("");
  const [studentName, setStudentName] = useState("");
  const [studentTargetBatchId, setStudentTargetBatchId] = useState<number>(1);
  const [showAddStudentForm, setShowAddStudentForm] = useState(false);
  const [showManageStudents, setShowManageStudents] = useState(false);
  const [attReportSuccess, setAttReportSuccess] = useState<string | null>(null);
  const [newBatchName, setNewBatchName] = useState("");
  const [newBatchTiming, setNewBatchTiming] = useState("");
  const [editBatchName, setEditBatchName] = useState("");
  const [editBatchTiming, setEditBatchTiming] = useState("");
  const [batchModalMode, setBatchModalMode] = useState<"add" | "edit" | null>(null);
  const [modalEditBatchId, setModalEditBatchId] = useState<number>(1);
  const [editingStudentCode, setEditingStudentCode] = useState<string | null>(null);
  const [editingStudentName, setEditingStudentName] = useState("");
  const [editingStudentBatchId, setEditingStudentBatchId] = useState<number>(1);
  const [guidelines, setGuidelines] = useState<string[]>([]);

  // Reports state
  const [attReport, setAttReport] = useState<AttendanceReportRow[]>([]);
  const [projReport, setProjReport] = useState<ProjectReportRow[]>([]);

  // Student detail modal
  const [selectedStudentDetail, setSelectedStudentDetail] = useState<StudentDetail | null>(
    null
  );

  // Assistant chat popup & shared voice/chat state
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [chromeMenuOpen, setChromeMenuOpen] = useState(false);
  const [voiceReplyOn, setVoiceReplyOn] = useState(true);
  const [showRobot, setShowRobot] = useState(true);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [isListeningMode, setIsListeningMode] = useState(true);
  const [listeningActive, setListeningActive] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const chromeMenuRef = useRef<HTMLDivElement | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const isListeningModeRef = useRef(true);
  const listeningActiveRef = useRef(false);
  const recStartingRef = useRef(false);
  const isRecordingRef = useRef(false);
  const isAiSpeakingRef = useRef(false);
  const isSendingRef = useRef(false);
  const aiSpeakCooldownTimerRef = useRef<number | null>(null);
  const aiSpeakMaxTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const interimCommitTimerRef = useRef<number | null>(null);
  const lastInterimRef = useRef("");
  const pendingVoiceCommandRef = useRef<string | null>(null);
  const consecutiveNetworkErrorsRef = useRef(0);
  const recognitionPausedByErrorRef = useRef(false);
  const lastHeardRef = useRef<{ text: string; time: number }>({ text: "", time: 0 });
  const sendChatCommandRef = useRef<(text: string) => Promise<void>>(async () => {});
  const uiActionHandlerRef = useRef<(action: { type: string; [key: string]: any }) => Promise<void>>(
    async () => {}
  );
  const startSpeechRecognitionLoopRef = useRef<(forceRestart?: boolean) => void>(() => {});

  // Living Robot Mascot state (blink, smile, Hi wave, rocket flight to nav buttons)
  const navButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const robotRestRef = useRef<HTMLDivElement | null>(null);
  const flightTimersRef = useRef<number[]>([]);
  const reactionTimerRef = useRef<number | null>(null);
  const scaredWakeTimerRef = useRef<number | null>(null);
  const autoSleepTimerRef = useRef<number | null>(null);

  const [robotExpression, setRobotExpression] = useState<RobotExpression>("happy");
  const [robotBlinking, setRobotBlinking] = useState(false);
  const [robotWaving, setRobotWaving] = useState(true);
  const [robotSpeech, setRobotSpeech] = useState<string | null>("Hi!");
  const [touchedNavPage, setTouchedNavPage] = useState<NavPage | null>(null);
  const [robotFlight, setRobotFlight] = useState<{
    stage: RobotFlightStage;
    targetPage: NavPage | null;
    startRect: { left: number; top: number; width: number; height: number } | null;
    hoverRect: { left: number; top: number; width: number; height: number } | null;
  }>({
    stage: "idle",
    targetPage: null,
    startRect: null,
    hoverRect: null,
  });

  const scheduleAutoSleep = useCallback(() => {
    if (autoSleepTimerRef.current) {
      window.clearTimeout(autoSleepTimerRef.current);
      autoSleepTimerRef.current = null;
    }
    if (!isListeningModeRef.current) return;

    const arm = (delayMs: number) => {
      if (autoSleepTimerRef.current) {
        window.clearTimeout(autoSleepTimerRef.current);
      }
      autoSleepTimerRef.current = window.setTimeout(() => {
        autoSleepTimerRef.current = null;
        if (!isListeningModeRef.current) return;
        if (isAiSpeakingRef.current || isRecordingRef.current || isSendingRef.current) {
          arm(5000);
          return;
        }
        setRobotWaving(false);
        setRobotSpeech(null);
        setRobotExpression("normal");
        setIsListeningMode(false);
      }, delayMs);
    };

    arm(2 * 60 * 1000);
  }, []);

  const triggerRobotGreeting = useCallback(
    (bubble = "Hi!", durationMs = 2400) => {
      if (reactionTimerRef.current) {
        window.clearTimeout(reactionTimerRef.current);
      }
      if (scaredWakeTimerRef.current) {
        window.clearTimeout(scaredWakeTimerRef.current);
        scaredWakeTimerRef.current = null;
      }
      if (isListeningModeRef.current) {
        scheduleAutoSleep();
      }
      setRobotExpression("happy");
      setRobotWaving(true);
      setRobotSpeech(bubble);
      setRobotBlinking(true);
      window.setTimeout(() => setRobotBlinking(false), 160);
      window.setTimeout(() => setRobotBlinking(true), 280);
      window.setTimeout(() => setRobotBlinking(false), 430);

      reactionTimerRef.current = window.setTimeout(() => {
        setRobotWaving(false);
        setRobotSpeech(null);
        setRobotExpression("normal");
      }, durationMs);
    },
    [scheduleAutoSleep]
  );

  // Periodic natural eye blinking & initial greeting
  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      setRobotWaving(false);
      setRobotSpeech(null);
      setRobotExpression("normal");
    }, 2400);

    const blinkInterval = window.setInterval(() => {
      setRobotBlinking(true);
      window.setTimeout(() => setRobotBlinking(false), 170);
    }, 3300);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(blinkInterval);
    };
  }, []);

  // Wave & smile when Chat Mode opens
  useEffect(() => {
    if (isChatOpen) {
      triggerRobotGreeting("Hi!", 2200);
    }
  }, [isChatOpen, triggerRobotGreeting]);

  const clearFlightTimers = useCallback(() => {
    flightTimersRef.current.forEach((id) => window.clearTimeout(id));
    flightTimersRef.current = [];
  }, []);

  const flyRobotToNavPage = useCallback(
    (targetPage: NavPage) => {
      clearFlightTimers();

      const restEl = robotRestRef.current;
      const btnEl = navButtonRefs.current[targetPage];
      if (!restEl || !btnEl || restEl.offsetParent === null) {
        setActivePage(targetPage);
        return;
      }

      const rRect = restEl.getBoundingClientRect();
      const bRect = btnEl.getBoundingClientRect();
      if (rRect.width === 0 || bRect.width === 0) {
        setActivePage(targetPage);
        return;
      }

      // Align the turned pressing pose's right-side raised hand (0.827, 0.388) onto the button
      const flightScale = 0.84;
      const fingerOffsetX = 0.827 * rRect.width * flightScale;
      const fingerOffsetY = 0.388 * rRect.height * flightScale;

      const tapX = bRect.left + bRect.width * 0.82;
      const tapY = bRect.top + bRect.height * 0.5;

      const startRect = {
        left: rRect.left,
        top: rRect.top,
        width: rRect.width,
        height: rRect.height,
      };
      const hoverRect = {
        left: tapX - fingerOffsetX,
        top: Math.max(6, tapY - fingerOffsetY),
        width: rRect.width,
        height: rRect.height,
      };

      // Never say "Hi!" while flying to open a page
      if (reactionTimerRef.current) {
        window.clearTimeout(reactionTimerRef.current);
      }
      setRobotWaving(false);
      setRobotSpeech(null);
      setRobotExpression("excited");

      // Phase 1: Takeoff in flying pose (image_ccb7504e)
      setRobotFlight({
        stage: "igniting",
        targetPage,
        startRect,
        hoverRect,
      });

      // Phase 2: Slow, smooth flight up to the target nav button (1200ms)
      const t1 = window.setTimeout(() => {
        setRobotFlight((prev) => ({ ...prev, stage: "flying_up" }));
      }, 320);

      // Phase 3: Turn (image_b02ad329) and press the button + activate page on touch (860ms)
      const t2 = window.setTimeout(() => {
        setRobotFlight((prev) => ({ ...prev, stage: "touching" }));
        setTouchedNavPage(targetPage);
        setActivePage(targetPage);
        setAttSuccess(null);
        setProjSuccess(null);
        setTaskSuccess(null);
        setTaskError(null);
      }, 1520);

      // Phase 4: Turn back to flying pose (image_ccb7504e) and fly down slowly (1200ms)
      const t3 = window.setTimeout(() => {
        setTouchedNavPage(null);
        setRobotFlight((prev) => ({ ...prev, stage: "returning" }));
      }, 2380);

      // Phase 5: Land smoothly and settle back in sidebar (350ms)
      const t4 = window.setTimeout(() => {
        setRobotFlight((prev) => ({ ...prev, stage: "settling" }));
        setRobotExpression("normal");
      }, 3600);

      const t5 = window.setTimeout(() => {
        setRobotFlight({
          stage: "idle",
          targetPage: null,
          startRect: null,
          hoverRect: null,
        });
      }, 3950);

      flightTimersRef.current = [t1, t2, t3, t4, t5];
    },
    [clearFlightTimers]
  );

  useEffect(() => {
    return () => {
      clearFlightTimers();
      if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
    };
  }, [clearFlightTimers]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
    void syncWorkspaceToFirestore(authUserRef.current);
  }, []);

  const stopAllSpeech = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      if (list.length > 0) {
        setAvailableVoices(list);
      }
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, []);

  const pickBestFemaleVoice = useCallback(
    (voices: SpeechSynthesisVoice[]): { voice: SpeechSynthesisVoice | null; isExplicitFemale: boolean } => {
      if (voices.length === 0) return { voice: null, isExplicitFemale: false };

      const priorityNames = [
        "google uk english female",
        "microsoft neerja",
        "microsoft heera",
        "veena",
        "lekha",
        "sangeeta",
        "aditi",
        "raveena",
        "microsoft zira",
        "microsoft aria",
        "microsoft jenny",
        "microsoft sonia",
        "microsoft libby",
        "microsoft natasha",
        "samantha",
        "victoria",
        "karen",
        "moira",
        "tessa",
        "serena",
        "ava",
        "emma",
        "allison",
        "susan",
        "fiona",
        "kate",
        "google us english",
      ];

      const femaleRegex =
        /female|woman|girl|neerja|heera|veena|lekha|sangeeta|aditi|raveena|zira|aria|jenny|sonia|libby|natasha|samantha|victoria|karen|moira|tessa|serena|ava|emma|allison|susan|fiona|kate|joanna|salli|kimberly|kendra|ivy|amy|priya|kavya/i;
      const maleRegex =
        /\bmale\b|man\b|boy\b|rishi|prabhat|daniel|alex|fred|david|mark|george|arthur|oliver|ryan|liam|thomas|guy|eric|christopher|james|andrew|william/i;

      const lowerMatches = (v: SpeechSynthesisVoice, target: string) =>
        v.name.toLowerCase().includes(target);

      for (const target of priorityNames) {
        const hit = voices.find((v) => lowerMatches(v, target));
        if (hit) return { voice: hit, isExplicitFemale: true };
      }

      const englishFemale = voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith("en") &&
          femaleRegex.test(v.name) &&
          !maleRegex.test(v.name)
      );
      if (englishFemale) return { voice: englishFemale, isExplicitFemale: true };

      const anyFemale = voices.find(
        (v) => femaleRegex.test(v.name) && !maleRegex.test(v.name)
      );
      if (anyFemale) return { voice: anyFemale, isExplicitFemale: true };

      const nonMaleEnglish =
        voices.find(
          (v) => v.lang.toLowerCase().startsWith("en-in") && !maleRegex.test(v.name)
        ) ||
        voices.find(
          (v) => v.lang.toLowerCase().startsWith("en") && !maleRegex.test(v.name)
        ) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("en")) ||
        voices[0];

      return { voice: nonMaleEnglish || null, isExplicitFemale: false };
    },
    []
  );

  useEffect(() => {
    if (!voiceReplyOn) {
      stopAllSpeech();
    }
  }, [stopAllSpeech, voiceReplyOn]);

  useEffect(() => {
    if (!settingsOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [settingsOpen]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [accountMenuOpen]);

  useEffect(() => {
    if (!chromeMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (chromeMenuRef.current && !chromeMenuRef.current.contains(e.target as Node)) {
        setChromeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [chromeMenuOpen]);

  const stopRecognitionInstance = useCallback(() => {
    if (restartTimerRef.current) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (interimCommitTimerRef.current) {
      window.clearTimeout(interimCommitTimerRef.current);
      interimCommitTimerRef.current = null;
    }
    lastInterimRef.current = "";
    recStartingRef.current = false;
    listeningActiveRef.current = false;
    setListeningActive(false);
    setLiveTranscript("");

    const rec = recognitionRef.current;
    if (rec) {
      recognitionRef.current = null;
      rec.onstart = null;
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      try {
        rec.abort();
      } catch {
        // Ignore abort errors
      }
    }
  }, []);

  const markAiSpeaking = useCallback(
    (speaking: boolean, maxDurationMs = 7000) => {
      if (aiSpeakCooldownTimerRef.current) {
        window.clearTimeout(aiSpeakCooldownTimerRef.current);
        aiSpeakCooldownTimerRef.current = null;
      }
      if (aiSpeakMaxTimerRef.current) {
        window.clearTimeout(aiSpeakMaxTimerRef.current);
        aiSpeakMaxTimerRef.current = null;
      }

      if (speaking) {
        isAiSpeakingRef.current = true;
        // Pause SpeechRecognition while Dine speaks so speaker output is never misheard
        stopRecognitionInstance();
        // Safety fallback in case Chrome drops SpeechSynthesisUtterance.onend
        aiSpeakMaxTimerRef.current = window.setTimeout(() => {
          aiSpeakMaxTimerRef.current = null;
          isAiSpeakingRef.current = false;
          if (
            isListeningModeRef.current &&
            !isRecordingRef.current &&
            !recognitionPausedByErrorRef.current
          ) {
            startSpeechRecognitionLoopRef.current(true);
          }
        }, maxDurationMs);
      } else {
        // Short cooldown after AI stops speaking before resuming mic listening
        aiSpeakCooldownTimerRef.current = window.setTimeout(() => {
          aiSpeakCooldownTimerRef.current = null;
          isAiSpeakingRef.current = false;
          if (
            isListeningModeRef.current &&
            !isRecordingRef.current &&
            !recognitionPausedByErrorRef.current
          ) {
            startSpeechRecognitionLoopRef.current(true);
          }
        }, 320);
      }
    },
    [stopRecognitionInstance]
  );

  const speakBrowserFemale = useCallback(
    (text: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      const cleanText = text.replace(/[*#`]/g, "").trim();
      if (!cleanText) return;
      try {
        stopAllSpeech();
        const voices = window.speechSynthesis.getVoices();
        const { voice, isExplicitFemale } = pickBestFemaleVoice(
          voices.length > 0 ? voices : availableVoices
        );
        const utterance = new SpeechSynthesisUtterance(cleanText);
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang || "en-IN";
        } else {
          utterance.lang = "en-IN";
        }
        utterance.rate = 1.0;
        utterance.pitch = isExplicitFemale ? 1.08 : 1.24;
        const maxMs = Math.min(12000, Math.max(2400, cleanText.length * 85));
        markAiSpeaking(true, maxMs);
        utterance.onend = () => markAiSpeaking(false);
        utterance.onerror = () => markAiSpeaking(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        markAiSpeaking(false);
      }
    },
    [availableVoices, markAiSpeaking, pickBestFemaleVoice, stopAllSpeech]
  );

  const speakReply = useCallback(
    async (text: string) => {
      const cleanText = text.replace(/[*#`]/g, "").trim();
      if (!cleanText) return;

      try {
        setVoiceError(null);
        stopAllSpeech();
        const maxMs = Math.min(14000, Math.max(3000, cleanText.length * 95));
        markAiSpeaking(true, maxMs);
        const resp = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: cleanText, voice: "Zephyr" }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.audio) {
          throw new Error(data.error || "TTS unavailable");
        }
        const audio = new Audio(
          `data:${data.mime_type || "audio/wav"};base64,${data.audio}`
        );
        activeAudioRef.current = audio;
        audio.onended = () => {
          if (activeAudioRef.current === audio) activeAudioRef.current = null;
          markAiSpeaking(false);
        };
        audio.onerror = () => markAiSpeaking(false);
        await audio.play();
      } catch {
        markAiSpeaking(false);
        speakBrowserFemale(cleanText);
      }
    },
    [markAiSpeaking, speakBrowserFemale, stopAllSpeech]
  );

  const sendChatCommand = useCallback(
    async (questionText: string) => {
      const trimmed = questionText.trim();
      if (!trimmed || isSendingRef.current) return;

      isSendingRef.current = true;
      if (isListeningModeRef.current) {
        scheduleAutoSleep();
      }
      const recentHistory = chatHistory.slice(-4);
      setChatHistory((prev) => [...prev, { role: "user", content: trimmed }]);
      setIsSending(true);

      try {
        const resp = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            batch_id: selectedBatchId,
            active_page: activePage,
            question: trimmed,
            history: recentHistory,
          }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || "Request failed");
        }

        const reply: string = data.answer || "";
        setChatHistory((prev) => [...prev, { role: "assistant", content: reply }]);

        if (data.ui_action) {
          await uiActionHandlerRef.current(data.ui_action);
        }

        const mutedByAction =
          data.ui_action?.type === "set_voice_reply" && data.ui_action?.enabled === false;
        const alreadyTestingVoice = data.ui_action?.type === "test_voice";
        const enabledByAction =
          data.ui_action?.type === "set_voice_reply" && data.ui_action?.enabled === true;

        if ((voiceReplyOn || enabledByAction) && !mutedByAction && !alreadyTestingVoice && reply) {
          void speakReply(reply);
        }

        if (data.navigate_to) {
          flyRobotToNavPage(data.navigate_to as NavPage);
        } else if (data.greeting) {
          triggerRobotGreeting("Hi!", 2600);
        } else {
          triggerRobotGreeting("Got it!", 1800);
        }

        if (data.switch_batch_id) {
          setSelectedBatchId(Number(data.switch_batch_id));
        }
        if (!data.ui_action) {
          triggerRefresh();
        }
      } catch (err: any) {
        const errMsg = `Error connecting to backend/LLM: ${err?.message || err}`;
        setChatHistory((prev) => [...prev, { role: "assistant", content: errMsg }]);
      } finally {
        isSendingRef.current = false;
        setIsSending(false);
        const queued = pendingVoiceCommandRef.current;
        if (queued) {
          pendingVoiceCommandRef.current = null;
          window.setTimeout(() => {
            if (!isSendingRef.current) {
              void sendChatCommandRef.current(queued);
            }
          }, 50);
        }
      }
    },
    [
      activePage,
      chatHistory,
      flyRobotToNavPage,
      scheduleAutoSleep,
      selectedBatchId,
      speakReply,
      triggerRefresh,
      triggerRobotGreeting,
      voiceReplyOn,
    ]
  );

  useEffect(() => {
    sendChatCommandRef.current = sendChatCommand;
  }, [sendChatCommand]);

  useEffect(() => {
    isSendingRef.current = isSending;
  }, [isSending]);

  useEffect(() => {
    isListeningModeRef.current = isListeningMode;
  }, [isListeningMode]);

  const submitVoiceTranscript = useCallback((rawText: string) => {
    const clean = rawText.trim();
    if (interimCommitTimerRef.current) {
      window.clearTimeout(interimCommitTimerRef.current);
      interimCommitTimerRef.current = null;
    }
    lastInterimRef.current = "";
    setLiveTranscript("");

    if (clean.length < 2) return;

    const now = Date.now();
    const isDuplicate =
      lastHeardRef.current.text.toLowerCase() === clean.toLowerCase() &&
      now - lastHeardRef.current.time < 2500;
    if (isDuplicate) return;

    lastHeardRef.current = { text: clean, time: now };
    if (isListeningModeRef.current) {
      scheduleAutoSleep();
    }
    if (isSendingRef.current) {
      pendingVoiceCommandRef.current = clean;
    } else {
      void sendChatCommandRef.current(clean);
    }
  }, [scheduleAutoSleep]);

  // Continuous always-on SpeechRecognition listening loop (uses fresh instance on each restart)
  const startSpeechRecognitionLoop = useCallback(
    (forceRestart = false) => {
      if (typeof window === "undefined") return;
      if (
        !isListeningModeRef.current ||
        isAiSpeakingRef.current ||
        isRecordingRef.current ||
        recognitionPausedByErrorRef.current
      ) {
        return;
      }

      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const SpeechRecCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

      if (!SpeechRecCtor) {
        listeningActiveRef.current = false;
        setListeningActive(false);
        setVoiceError(
          "Live browser listening is unavailable here. Use the Record button in Chat Mode."
        );
        return;
      }

      if (!forceRestart && (recognitionRef.current || recStartingRef.current)) {
        return;
      }

      if (forceRestart) {
        stopRecognitionInstance();
      }

      if (restartTimerRef.current) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }

      const recognition = new SpeechRecCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = "en-IN";
      recognitionRef.current = recognition;
      recStartingRef.current = true;

      recognition.onstart = () => {
        if (recognitionRef.current !== recognition) return;
        recStartingRef.current = false;
        consecutiveNetworkErrorsRef.current = 0;
        listeningActiveRef.current = true;
        setListeningActive(true);
        setVoiceError(null);
      };

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        if (
          recognitionRef.current !== recognition ||
          isAiSpeakingRef.current ||
          isRecordingRef.current
        ) {
          return;
        }

        let interim = "";
        let finalChunk = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const txt = res[0]?.transcript || "";
          if (res.isFinal) {
            finalChunk += " " + txt;
          } else {
            interim += " " + txt;
          }
        }

        const cleanFinal = finalChunk.trim();
        const cleanInterim = interim.trim();

        if (cleanFinal.length >= 2) {
          submitVoiceTranscript(cleanFinal);
          return;
        }

        if (cleanInterim.length >= 2) {
          lastInterimRef.current = cleanInterim;
          setLiveTranscript(cleanInterim);

          if (interimCommitTimerRef.current) {
            window.clearTimeout(interimCommitTimerRef.current);
          }
          interimCommitTimerRef.current = window.setTimeout(() => {
            interimCommitTimerRef.current = null;
            if (
              lastInterimRef.current &&
              !isAiSpeakingRef.current &&
              !isRecordingRef.current
            ) {
              submitVoiceTranscript(lastInterimRef.current);
            }
          }, 950);
        } else if (!cleanInterim) {
          setLiveTranscript("");
        }
      };

      recognition.onerror = (ev: { error?: string }) => {
        if (recognitionRef.current !== recognition) return;
        recStartingRef.current = false;
        const errCode = ev?.error || "";

        if (errCode === "not-allowed" || errCode === "service-not-allowed") {
          recognitionPausedByErrorRef.current = true;
          listeningActiveRef.current = false;
          setListeningActive(false);
          setVoiceError("Allow microphone permission, then tap Resume Mic.");
        } else if (errCode === "audio-capture") {
          recognitionPausedByErrorRef.current = true;
          listeningActiveRef.current = false;
          setListeningActive(false);
          setVoiceError("No microphone detected. Check your mic and tap Resume Mic.");
        } else if (errCode === "network") {
          consecutiveNetworkErrorsRef.current += 1;
          if (consecutiveNetworkErrorsRef.current >= 3) {
            recognitionPausedByErrorRef.current = true;
            listeningActiveRef.current = false;
            setListeningActive(false);
            setVoiceError(
              "Live browser speech hit a network error. Use the Record button in Chat Mode or tap Resume Mic."
            );
          }
        }
      };

      recognition.onend = () => {
        recStartingRef.current = false;
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        listeningActiveRef.current = false;
        setListeningActive(false);

        const lingeringInterim = lastInterimRef.current;
        if (lingeringInterim && !isAiSpeakingRef.current && !isRecordingRef.current) {
          submitVoiceTranscript(lingeringInterim);
        } else {
          if (interimCommitTimerRef.current) {
            window.clearTimeout(interimCommitTimerRef.current);
            interimCommitTimerRef.current = null;
          }
          lastInterimRef.current = "";
          setLiveTranscript("");
        }

        if (
          isListeningModeRef.current &&
          !isAiSpeakingRef.current &&
          !isRecordingRef.current &&
          !recognitionPausedByErrorRef.current
        ) {
          const delay = consecutiveNetworkErrorsRef.current > 0 ? 750 : 260;
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            startSpeechRecognitionLoopRef.current(true);
          }, delay);
        }
      };

      try {
        recognition.start();
      } catch {
        recStartingRef.current = false;
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }
        listeningActiveRef.current = false;
        setListeningActive(false);
      }
    },
    [stopRecognitionInstance, submitVoiceTranscript]
  );

  useEffect(() => {
    startSpeechRecognitionLoopRef.current = startSpeechRecognitionLoop;
  }, [startSpeechRecognitionLoop]);

  useEffect(() => {
    isListeningModeRef.current = isListeningMode;
    if (!isListeningMode) {
      if (autoSleepTimerRef.current) {
        window.clearTimeout(autoSleepTimerRef.current);
        autoSleepTimerRef.current = null;
      }
      recognitionPausedByErrorRef.current = false;
      consecutiveNetworkErrorsRef.current = 0;
      stopRecognitionInstance();
      return;
    }

    scheduleAutoSleep();
    startSpeechRecognitionLoop(false);

    // If browser blocked auto-start prior to first user click, unlock on first pointer/key gesture
    const unlockOnGesture = () => {
      if (
        isListeningModeRef.current &&
        !listeningActiveRef.current &&
        !recStartingRef.current &&
        !isAiSpeakingRef.current &&
        !isRecordingRef.current &&
        !recognitionPausedByErrorRef.current
      ) {
        startSpeechRecognitionLoop(true);
      }
    };
    window.addEventListener("pointerdown", unlockOnGesture, { once: true });
    window.addEventListener("keydown", unlockOnGesture, { once: true });

    return () => {
      window.removeEventListener("pointerdown", unlockOnGesture);
      window.removeEventListener("keydown", unlockOnGesture);
    };
  }, [isListeningMode, scheduleAutoSleep, startSpeechRecognitionLoop, stopRecognitionInstance]);

  useEffect(() => {
    return () => {
      stopRecognitionInstance();
      if (aiSpeakCooldownTimerRef.current) {
        window.clearTimeout(aiSpeakCooldownTimerRef.current);
      }
      if (aiSpeakMaxTimerRef.current) {
        window.clearTimeout(aiSpeakMaxTimerRef.current);
      }
      if (autoSleepTimerRef.current) {
        window.clearTimeout(autoSleepTimerRef.current);
      }
      if (scaredWakeTimerRef.current) {
        window.clearTimeout(scaredWakeTimerRef.current);
      }
    };
  }, [stopRecognitionInstance]);

  const handleToggleListening = useCallback(() => {
    setVoiceError(null);
    if (
      isListeningMode &&
      (!listeningActiveRef.current || recognitionPausedByErrorRef.current)
    ) {
      consecutiveNetworkErrorsRef.current = 0;
      recognitionPausedByErrorRef.current = false;
      scheduleAutoSleep();
      startSpeechRecognitionLoop(true);
      return;
    }
    setIsListeningMode((prev) => {
      const next = !prev;
      if (next) {
        consecutiveNetworkErrorsRef.current = 0;
        recognitionPausedByErrorRef.current = false;
      }
      return next;
    });
  }, [isListeningMode, scheduleAutoSleep, startSpeechRecognitionLoop]);

  const handleStartledWakeUp = useCallback(() => {
    if (isListeningModeRef.current) {
      triggerRobotGreeting("Listening!", 1800);
      return;
    }

    if (reactionTimerRef.current) {
      window.clearTimeout(reactionTimerRef.current);
      reactionTimerRef.current = null;
    }
    if (scaredWakeTimerRef.current) {
      window.clearTimeout(scaredWakeTimerRef.current);
      scaredWakeTimerRef.current = null;
    }

    setRobotWaving(false);
    setRobotExpression("scared");
    setRobotSpeech("Whoa!! I'm awake!");

    setVoiceError(null);
    consecutiveNetworkErrorsRef.current = 0;
    recognitionPausedByErrorRef.current = false;
    isListeningModeRef.current = true;
    setIsListeningMode(true);
    scheduleAutoSleep();
    startSpeechRecognitionLoop(true);

    scaredWakeTimerRef.current = window.setTimeout(() => {
      scaredWakeTimerRef.current = null;
      setRobotExpression("normal");
      setRobotSpeech(null);
    }, 1750);
  }, [scheduleAutoSleep, startSpeechRecognitionLoop, triggerRobotGreeting]);

  const handleToggleRecording = useCallback(async () => {
    setVoiceError(null);

    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    try {
      stopAllSpeech();
      isAiSpeakingRef.current = false;
      isRecordingRef.current = true;
      stopRecognitionInstance();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const mimeType = recorder.mimeType || "audio/webm";
        const audioBlob = new Blob(chunksRef.current, { type: mimeType });
        isRecordingRef.current = false;

        if (audioBlob.size === 0) {
          if (
            isListeningModeRef.current &&
            !recognitionPausedByErrorRef.current &&
            !isAiSpeakingRef.current
          ) {
            startSpeechRecognitionLoopRef.current(true);
          }
          return;
        }

        setIsTranscribing(true);
        try {
          const formData = new FormData();
          formData.append("file", audioBlob, "voice.webm");
          const tResp = await fetch("/api/transcribe", {
            method: "POST",
            body: formData,
          });
          const tData = await tResp.json();
          if (!tResp.ok) {
            throw new Error(tData.error || "Transcription failed");
          }
          const spokenText = (tData.text || "").trim();
          if (spokenText) {
            await sendChatCommandRef.current(spokenText);
          }
        } catch (err: any) {
          setVoiceError(`Voice error: ${err?.message || err}`);
        } finally {
          setIsTranscribing(false);
          if (
            isListeningModeRef.current &&
            !recognitionPausedByErrorRef.current &&
            !isAiSpeakingRef.current
          ) {
            startSpeechRecognitionLoopRef.current(true);
          }
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch (err: any) {
      isRecordingRef.current = false;
      setVoiceError(`Microphone access error: ${err?.message || err}`);
      if (
        isListeningModeRef.current &&
        !recognitionPausedByErrorRef.current &&
        !isAiSpeakingRef.current
      ) {
        startSpeechRecognitionLoopRef.current(true);
      }
    }
  }, [isRecording, stopAllSpeech, stopRecognitionInstance]);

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
    const loadData = async () => {
      try {
        const dashRes = await fetch(`/api/dashboard/${selectedBatchId}`);
        if (dashRes.ok) setSummary(await dashRes.json());

        if (activePage === "Attendance") {
          const r = await fetch(`/api/attendance/${selectedBatchId}`);
          if (r.ok) setAttData(await r.json());
        } else if (activePage === "Projects") {
          const r = await fetch(`/api/projects/${selectedBatchId}`);
          if (r.ok) setProjData(await r.json());
        } else if (activePage === "Tasks") {
          const [taskRes, gRes] = await Promise.all([
            fetch(`/api/tasks/${selectedBatchId}`),
            fetch("/api/guidelines"),
          ]);
          if (taskRes.ok) setTaskGrid(await taskRes.json());
          if (gRes.ok) setGuidelines(await gRes.json());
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
    void loadData();
  }, [activePage, selectedBatchId, refreshTick]);

  const selectedBatchLabel = useMemo(() => {
    const found = batches.find((b) => b.batch_id === selectedBatchId);
    return found ? `${found.batch_name} (${found.timing})` : `Batch ${selectedBatchId}`;
  }, [batches, selectedBatchId]);

  const filteredAttRows = useMemo(() => {
    const q = attSearch.trim().toLowerCase();
    return attData.rows.filter((r) => {
      const matchesSearch =
        !q ||
        r.student_name.toLowerCase().includes(q) ||
        r.student_code.toLowerCase().includes(q);
      if (!matchesSearch) return false;
      if (attFilter === "At Risk") return r.is_at_risk;
      if (attFilter !== "All") return r.today_status === attFilter;
      return true;
    });
  }, [attData.rows, attSearch, attFilter]);

  const filteredProjRows = useMemo(() => {
    const q = projSearch.trim().toLowerCase();
    if (!q) return projData.rows;
    return projData.rows.filter(
      (r) =>
        r.student_name.toLowerCase().includes(q) ||
        r.student_code.toLowerCase().includes(q)
    );
  }, [projData.rows, projSearch]);

  const filteredTaskRows = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    if (!q) return taskGrid.rows;
    return taskGrid.rows.filter(
      (r) =>
        r.student_name.toLowerCase().includes(q) ||
        r.student_code.toLowerCase().includes(q)
    );
  }, [taskGrid.rows, taskSearch]);

  const attCounts = useMemo(() => {
    const p = filteredAttRows.filter((r) => r.today_status === "Present").length;
    const o = filteredAttRows.filter((r) => r.today_status === "Online").length;
    const a = filteredAttRows.filter((r) => r.today_status === "Absent").length;
    return { total: filteredAttRows.length, p, o, a };
  }, [filteredAttRows]);

  const openStudentModal = async (code: string) => {
    try {
      const r = await fetch(`/api/students/${encodeURIComponent(code)}/history`);
      if (r.ok) {
        setSelectedStudentDetail(await r.json());
      }
    } catch {
      // Ignore modal error
    }
  };

  const handleBulkStatus = (status: AttendanceStatus) => {
    setAttData((prev) => ({
      ...prev,
      rows: prev.rows.map((r) => ({ ...r, today_status: status })),
    }));
    setAttSuccess(`All rows set to ${status}. Click "Save Grid Changes" to persist.`);
  };

  const handleSaveAttendance = async () => {
    setAttSuccess(null);
    const updates = attData.rows.map((row) => ({
      student_code: row.student_code,
      today_status: row.today_status,
    }));
    await fetch(`/api/attendance/${selectedBatchId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates }),
    });
    setAttSuccess("Today's attendance saved successfully!");
    triggerRefresh();
  };

  const handleSaveProjects = async () => {
    setProjSuccess(null);
    await fetch(`/api/projects/${selectedBatchId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: projData.rows }),
    });
    setProjSuccess("Weekly project status saved successfully!");
    triggerRefresh();
  };

  const handleAddProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setProjSuccess(null);
    const title = newProjectTitle.trim();
    if (!title) return;
    const res = await fetch("/api/projects/columns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_title: title }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.added === false) {
      setProjSuccess(`Project "${title}" already exists.`);
    } else {
      setProjSuccess(`Added new project "${title}"!`);
    }
    setNewProjectTitle("");
    setShowAddProjectForm(false);
    triggerRefresh();
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttReportSuccess(null);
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
    setAttReportSuccess(`${studentName.trim()} (${studentCode.trim()}) added!`);
    setStudentCode("");
    setStudentName("");
    setShowAddStudentForm(false);
    triggerRefresh();
  };

  const handleUpdateStudent = async (code: string) => {
    setAttReportSuccess(null);
    if (!editingStudentName.trim()) return;
    await fetch(`/api/students/${encodeURIComponent(code)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        student_name: editingStudentName.trim(),
        batch_id: editingStudentBatchId,
      }),
    });
    setEditingStudentCode(null);
    setAttReportSuccess(`Updated student ${code}!`);
    triggerRefresh();
  };

  const handleDeleteStudent = async (code: string, name: string) => {
    setAttReportSuccess(null);
    await fetch(`/api/students/${encodeURIComponent(code)}`, {
      method: "DELETE",
    });
    void deleteFirestoreRecord(authUserRef.current, "students", code).catch(() => {});
    setAttReportSuccess(`Deleted ${name} (${code}).`);
    triggerRefresh();
  };

  const resetTaskForm = () => {
    setEditingTaskId(null);
    setTaskDate(new Date().toISOString().slice(0, 10));
    setTaskTitle("");
    setTaskNotes("");
    setTaskFile(null);
    setExistingTaskFile(null);
    if (taskFileInputRef.current) {
      taskFileInputRef.current.value = "";
    }
  };

  const openCreateTaskForm = () => {
    resetTaskForm();
    setTaskSuccess(null);
    setTaskError(null);
    setShowTaskForm(true);
  };

  const openEditTaskForm = (task: DailyTask) => {
    setEditingTaskId(task.task_id);
    setTaskDate(task.task_date);
    setTaskTitle(task.title);
    setTaskNotes(task.notes);
    setTaskFile(null);
    setExistingTaskFile(
      task.file_name
        ? {
            file_name: task.file_name,
            download_url: task.download_url,
            storage_path: task.storage_path,
            content_type: task.content_type,
            size_bytes: task.size_bytes,
          }
        : null
    );
    if (taskFileInputRef.current) {
      taskFileInputRef.current.value = "";
    }
    setTaskSuccess(null);
    setTaskError(null);
    setShowTaskForm(true);
  };

  const handleTaskFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTaskError(null);
    const chosen = e.target.files?.[0] || null;
    if (!chosen) {
      setTaskFile(null);
      return;
    }
    if (chosen.size <= 0) {
      setTaskError("Selected file is empty.");
      setTaskFile(null);
      return;
    }
    if (chosen.size > 25 * 1024 * 1024) {
      setTaskError("File exceeds the 25 MB limit.");
      setTaskFile(null);
      return;
    }
    setTaskFile(chosen);
  };

  const handleSaveTaskForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setTaskSuccess(null);
    setTaskError(null);

    const cleanTitle = taskTitle.trim();
    const cleanNotes = taskNotes.trim();
    if (!cleanTitle) {
      setTaskError("Please enter a daily task title.");
      return;
    }

    setIsSavingTask(true);
    try {
      let attachmentMeta: {
        file_name?: string;
        download_url?: string;
        storage_path?: string;
        content_type?: string;
        size_bytes?: number;
      } = existingTaskFile ? { ...existingTaskFile } : {};

      if (taskFile) {
        const currentUser = authUserRef.current;
        if (currentUser && currentUser.emailVerified) {
          const fileId = `taskfile_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const safeFileName = taskFile.name.replace(/[^\w.\-() ]+/g, "_").slice(0, 140);
          const storagePath = `uploads/${currentUser.uid}/${fileId}_${safeFileName}`;
          const contentType = taskFile.type || "application/octet-stream";
          const storageRef = ref(storage, storagePath);
          const uploadSnap = await uploadBytes(storageRef, taskFile, { contentType });
          const downloadUrl = await getDownloadURL(uploadSnap.ref);

          const uploaderName = (
            currentUser.displayName ||
            currentUser.email?.split("@")[0] ||
            "Instructor"
          )
            .trim()
            .slice(0, 100);

          try {
            await setDoc(doc(db, "uploadedFiles", fileId), {
              ownerId: currentUser.uid,
              uploaderName,
              fileName: taskFile.name.slice(0, 200),
              storagePath: storagePath.slice(0, 400),
              downloadUrl,
              contentType: contentType.slice(0, 150),
              sizeBytes: taskFile.size,
              category: "Daily Tasks",
              batchId: Number(selectedBatchId) || 1,
              notes: cleanNotes.slice(0, 300) || cleanTitle.slice(0, 300),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (fsErr) {
            handleFirestoreError(fsErr, OperationType.CREATE, `uploadedFiles/${fileId}`);
          }

          attachmentMeta = {
            file_name: taskFile.name.slice(0, 200),
            download_url: downloadUrl,
            storage_path: storagePath.slice(0, 400),
            content_type: contentType.slice(0, 150),
            size_bytes: taskFile.size,
          };
        } else {
          const formData = new FormData();
          formData.append("file", taskFile);
          const upRes = await fetch("/api/tasks/upload", {
            method: "POST",
            body: formData,
          });
          const upData = await upRes.json().catch(() => ({}));
          if (!upRes.ok) {
            throw new Error(upData.error || "Failed to upload task file.");
          }
          attachmentMeta = {
            file_name: upData.file_name,
            download_url: upData.download_url,
            content_type: upData.content_type,
            size_bytes: upData.size_bytes,
          };
        }
      }

      const payload = {
        task_date: taskDate,
        title: cleanTitle,
        notes: cleanNotes,
        ...attachmentMeta,
      };

      const resp = editingTaskId
        ? await fetch(`/api/tasks/item/${encodeURIComponent(editingTaskId)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          })
        : await fetch(`/api/tasks/${selectedBatchId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });

      const resData = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resData.error || "Failed to save daily task.");
      }

      setTaskSuccess(
        editingTaskId
          ? `Updated daily task "${cleanTitle}"!`
          : `Posted daily task "${cleanTitle}"!`
      );
      setShowTaskForm(false);
      resetTaskForm();
      triggerRefresh();
    } catch (err: any) {
      setTaskError(err?.message || "Failed to save daily task.");
    } finally {
      setIsSavingTask(false);
    }
  };

  const handleDeleteTask = async (task: DailyTask) => {
    setTaskSuccess(null);
    setTaskError(null);
    const resp = await fetch(`/api/tasks/item/${encodeURIComponent(task.task_id)}`, {
      method: "DELETE",
    });
    if (resp.ok) {
      void deleteFirestoreRecord(authUserRef.current, "dailyTasks", task.task_id).catch(() => {});
      setTaskSuccess(`Deleted task "${task.title}".`);
      triggerRefresh();
    }
  };

  const handleSaveTaskCompletions = async () => {
    setTaskSuccess(null);
    setTaskError(null);
    await fetch(`/api/tasks/${selectedBatchId}/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: taskGrid.rows }),
    });
    setTaskSuccess("Daily task completion grid saved successfully!");
    triggerRefresh();
  };

  const handleExportAttendanceCsv = async () => {
    let rowsToExport = attReport;
    if (rowsToExport.length === 0) {
      const r = await fetch(`/api/reports/attendance/${selectedBatchId}`);
      if (r.ok) {
        rowsToExport = await r.json();
        setAttReport(rowsToExport);
      }
    }
    if (rowsToExport.length === 0) return;
    const exportRows = rowsToExport.map((r) => {
      const row: Record<string, string | number> = {
        "Student ID": r.student_code,
        "Student Name": r.student_name,
      };
      (r.daily_records || []).forEach((d) => {
        row[d.day_label] = d.att_status || "-";
      });
      row["Present"] = r.present_count;
      row["Online"] = r.online_count;
      row["Absent"] = r.absent_count;
      row["Total"] = r.total_days;
      row["Attendance %"] = `${r.attendance_pct}%`;
      return row;
    });
    downloadCsv("attendance_report.csv", toCsv(exportRows));
  };

  const handleExportProjectCsv = async () => {
    let rowsToExport = projReport;
    if (rowsToExport.length === 0) {
      const r = await fetch(`/api/reports/projects/${selectedBatchId}`);
      if (r.ok) {
        rowsToExport = await r.json();
        setProjReport(rowsToExport);
      }
    }
    if (rowsToExport.length === 0) return;
    const exportRows = rowsToExport.map((r) => {
      const row: Record<string, string | number> = {
        "Student ID": r.student_code,
        "Student Name": r.student_name,
      };
      const wks =
        r.weeks || rowsToExport[0]?.weeks || ["Week 1", "Week 2", "Week 3"];
      wks.forEach((wk, idx) => {
        row[wk] =
          r.project_statuses?.[wk] ??
          (idx === 0
            ? r["Week 1"]
            : idx === 1
            ? r["Week 2"]
            : idx === 2
            ? r["Week 3"]
            : "Not Started");
      });
      row["Completed"] = r.completed_count;
      row["Completion %"] = `${r.completion_pct}%`;
      return row;
    });
    downloadCsv("project_report.csv", toCsv(exportRows));
  };

  uiActionHandlerRef.current = async (action) => {
    switch (action.type) {
      case "save_grid": {
        if (action.page === "Tasks") {
          if (taskGrid.rows.length > 0) {
            await handleSaveTaskCompletions();
          } else {
            const r = await fetch(`/api/tasks/${selectedBatchId}`);
            if (r.ok) {
              const loaded: TaskGridResponse = await r.json();
              setTaskGrid(loaded);
              await fetch(`/api/tasks/${selectedBatchId}/completions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ updates: loaded.rows }),
              });
              setTaskSuccess("Daily task completion grid saved successfully!");
              triggerRefresh();
            }
          }
        } else if (action.page === "Projects") {
          if (projData.rows.length > 0) {
            await handleSaveProjects();
          } else {
            const r = await fetch(`/api/projects/${selectedBatchId}`);
            if (r.ok) {
              const loaded: ProjectGridResponse = await r.json();
              setProjData(loaded);
              await fetch(`/api/projects/${selectedBatchId}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ updates: loaded.rows }),
              });
              setProjSuccess("Weekly project status saved successfully!");
              triggerRefresh();
            }
          }
        } else {
          if (attData.rows.length > 0) {
            await handleSaveAttendance();
          } else {
            const r = await fetch(`/api/attendance/${selectedBatchId}`);
            if (r.ok) {
              const loaded: AttendanceGridResponse = await r.json();
              setAttData(loaded);
              const updates = loaded.rows.map((row) => ({
                student_code: row.student_code,
                today_status: row.today_status,
              }));
              await fetch(`/api/attendance/${selectedBatchId}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ updates }),
              });
              setAttSuccess("Today's attendance saved successfully!");
              triggerRefresh();
            }
          }
        }
        break;
      }
      case "bulk_attendance": {
        const nextStatus = action.status as AttendanceStatus;
        if (attData.rows.length > 0) {
          handleBulkStatus(nextStatus);
        } else {
          const r = await fetch(`/api/attendance/${selectedBatchId}`);
          if (r.ok) {
            const loaded: AttendanceGridResponse = await r.json();
            setAttData({
              ...loaded,
              rows: loaded.rows.map((row) => ({ ...row, today_status: nextStatus })),
            });
            setAttSuccess(
              `All rows set to ${nextStatus}. Click "Save Grid Changes" to persist.`
            );
          }
        }
        break;
      }
      case "filter_attendance": {
        setAttFilter(action.filter as AttendanceFilter);
        break;
      }
      case "set_search": {
        const q = String(action.query ?? "");
        if (action.page === "Tasks") {
          setTaskSearch(q);
        } else if (action.page === "Projects") {
          setProjSearch(q);
        } else {
          setAttSearch(q);
        }
        break;
      }
      case "export_csv": {
        if (action.page === "Project Report") {
          await handleExportProjectCsv();
        } else {
          await handleExportAttendanceCsv();
        }
        break;
      }
      case "open_add_student": {
        setStudentTargetBatchId(selectedBatchId);
        setAttReportSuccess(null);
        setShowManageStudents(false);
        setShowAddStudentForm(true);
        break;
      }
      case "close_add_student": {
        setShowAddStudentForm(false);
        break;
      }
      case "open_manage_students": {
        setAttReportSuccess(null);
        setShowAddStudentForm(false);
        setShowManageStudents(true);
        break;
      }
      case "close_manage_students": {
        setEditingStudentCode(null);
        setShowManageStudents(false);
        break;
      }
      case "open_add_project": {
        setProjSuccess(null);
        setShowAddProjectForm(true);
        break;
      }
      case "close_add_project": {
        setShowAddProjectForm(false);
        break;
      }
      case "project_column_added": {
        setProjSuccess(`Added new project "${action.week}"!`);
        triggerRefresh();
        break;
      }
      case "open_add_task": {
        openCreateTaskForm();
        break;
      }
      case "close_add_task": {
        setShowTaskForm(false);
        break;
      }
      case "show_guidelines": {
        setShowGuidelines(true);
        break;
      }
      case "open_batch_modal": {
        if (action.mode === "add") {
          setNewBatchName("");
          setNewBatchTiming("");
          setBatchModalMode("add");
        } else {
          const current = batches.find((b) => b.batch_id === selectedBatchId);
          setModalEditBatchId(selectedBatchId);
          setEditBatchName(current?.batch_name || "");
          setEditBatchTiming(current?.timing || "");
          setBatchModalMode("edit");
        }
        break;
      }
      case "open_student_modal": {
        if (action.student_code) {
          await openStudentModal(String(action.student_code));
        }
        break;
      }
      case "set_chat_open": {
        setChromeMenuOpen(false);
        setIsChatOpen(Boolean(action.open));
        break;
      }
      case "set_settings_open": {
        setChromeMenuOpen(false);
        setAccountMenuOpen(false);
        setSettingsOpen(Boolean(action.open));
        break;
      }
      case "set_chrome_menu": {
        setSettingsOpen(false);
        setAccountMenuOpen(false);
        setChromeMenuOpen(Boolean(action.open));
        break;
      }
      case "set_account_menu": {
        setSettingsOpen(false);
        setChromeMenuOpen(false);
        setAccountMenuOpen(Boolean(action.open));
        break;
      }
      case "set_listening": {
        setVoiceError(null);
        if (action.enabled) {
          consecutiveNetworkErrorsRef.current = 0;
          recognitionPausedByErrorRef.current = false;
          setIsListeningMode(true);
          if (isListeningMode && (!listeningActiveRef.current || recognitionPausedByErrorRef.current)) {
            startSpeechRecognitionLoop(true);
          }
        } else {
          setIsListeningMode(false);
        }
        break;
      }
      case "toggle_listening": {
        handleToggleListening();
        break;
      }
      case "set_show_robot": {
        setShowRobot(Boolean(action.show));
        break;
      }
      case "set_voice_reply": {
        setVoiceReplyOn(Boolean(action.enabled));
        break;
      }
      case "test_voice": {
        void speakReply("Hi! I am Dine, your AI attendance assistant. How can I help you today?");
        break;
      }
      case "toggle_recording": {
        void handleToggleRecording();
        break;
      }
      case "open_auth": {
        setChromeMenuOpen(false);
        setAccountMenuOpen(false);
        setAuthModalMode(action.mode === "signup" ? "signup" : "signin");
        break;
      }
      case "sign_out": {
        setChromeMenuOpen(false);
        setAccountMenuOpen(false);
        if (authUser) {
          await signOut(auth);
        }
        break;
      }
      case "close_all_modals": {
        setBatchModalMode(null);
        setAuthModalMode(null);
        setSelectedStudentDetail(null);
        setSettingsOpen(false);
        setChromeMenuOpen(false);
        setAccountMenuOpen(false);
        setShowAddProjectForm(false);
        setShowTaskForm(false);
        setShowAddStudentForm(false);
        setShowManageStudents(false);
        break;
      }
      default:
        break;
    }
  };

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-gray-50/40 text-[#262730]">
      {/* Sidebar */}
      <aside className="w-full md:w-64 shrink-0 bg-[#f0f2f6] border-b md:border-b-0 md:border-r border-gray-200 p-5 flex flex-col justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 mb-4">
            Batch &amp; Student Control
          </h2>
          <nav className="flex flex-row md:flex-col gap-2 overflow-x-auto">
            {NAV_ITEMS.map((item) => {
              const isActive = activePage === item;
              const isTouched = touchedNavPage === item;
              return (
                <button
                  key={item}
                  ref={(el) => {
                    navButtonRefs.current[item] = el;
                  }}
                  type="button"
                  onClick={() => {
                    setActivePage(item);
                    setAttSuccess(null);
                    setProjSuccess(null);
                    setTaskSuccess(null);
                    setTaskError(null);
                  }}
                  className={`relative text-left px-3.5 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-all duration-200 ${
                    isActive
                      ? "bg-[#ff4b4b] text-white shadow-xs"
                      : "bg-white text-gray-800 border border-gray-300 hover:bg-gray-50"
                  } ${
                    isTouched
                      ? "ring-4 ring-cyan-400/80 scale-[1.03] shadow-lg"
                      : ""
                  }`}
                >
                  {item}
                  {isTouched && (
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-cyan-300 animate-ping" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {showRobot && (
          <div className="hidden md:flex flex-1 items-center justify-center py-4 min-h-0">
            <div
              ref={robotRestRef}
              className={`w-full max-w-[195px] transition-opacity duration-150 ${
                robotFlight.stage !== "idle" ? "opacity-0 pointer-events-none" : "opacity-100"
              }`}
            >
              <RobotMascot
                expression={robotExpression}
                isBlinking={robotBlinking}
                isWaving={robotWaving}
                isSleeping={!isListeningMode}
                flightStage="idle"
                speechBubble={robotSpeech}
                isIdleAlive={true}
                onClick={() =>
                  triggerRobotGreeting(
                    isListeningMode ? "Hi!" : "Zzz... Double-tap to wake",
                    2200
                  )
                }
                onDoubleTouch={handleStartledWakeUp}
              />
            </div>
          </div>
        )}

        <div className="hidden md:block pt-4 border-t border-gray-200 text-xs text-gray-600 space-y-1">
          <div className="font-medium text-gray-800">
            Active Roster: {summary.total_all_students} Students
          </div>
          <div>Minimum Attendance Policy: 75%</div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 md:p-7 w-full">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 mb-6 pb-4 border-b border-gray-200/80">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">
              My Student Details
            </h1>
            <p className="text-sm text-gray-500 mt-0.5">
              Daily attendance tracking, weekly project milestones, and AI assistant
            </p>
          </div>

          <div className="flex flex-col items-end w-full xl:w-auto gap-1.5">
            {/* Aligned Toolbar: Batch Selector + Round Profile Logo + Chrome Menu */}
            <div className="relative flex flex-wrap items-center justify-end gap-2 w-full xl:w-auto">
              <select
                id="batch-selector"
                aria-label="Select Batch"
                value={selectedBatchId}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__add_batch__") {
                    setNewBatchName("");
                    setNewBatchTiming("");
                    setBatchModalMode("add");
                    return;
                  }
                  if (val === "__edit_batch__") {
                    const current = batches.find((b) => b.batch_id === selectedBatchId);
                    setModalEditBatchId(selectedBatchId);
                    setEditBatchName(current?.batch_name || "");
                    setEditBatchTiming(current?.timing || "");
                    setBatchModalMode("edit");
                    return;
                  }
                  setSelectedBatchId(Number(val));
                }}
                className="h-9 px-3 text-xs sm:text-sm font-medium bg-white border border-gray-300 rounded-lg text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
              >
                {batches.map((b) => (
                  <option key={b.batch_id} value={b.batch_id}>
                    {b.batch_name} ({b.timing})
                  </option>
                ))}
                <option disabled>──────────────</option>
                <option value="__add_batch__">+ Add New Batch</option>
                <option value="__edit_batch__">Edit Existing Batch</option>
              </select>

              {/* Round Chat Mode Logo Button centered between Batch Selector and Gmail/Profile Logo */}
              <button
                type="button"
                onClick={() => {
                  setChromeMenuOpen(false);
                  setSettingsOpen(false);
                  setAccountMenuOpen(false);
                  setIsChatOpen((prev) => !prev);
                }}
                aria-label="Chat Mode"
                title={isChatOpen ? "Close Chat Mode" : "Open Chat Mode"}
                className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center transition-all shadow-xs focus:outline-none ${
                  isChatOpen
                    ? "ring-2 ring-[#ff4b4b] scale-105"
                    : "ring-2 ring-white border border-gray-200 hover:ring-cyan-400"
                }`}
              >
                <img
                  src="/assets/aistudio/image_3ac533a1.png"
                  alt="Chat Mode"
                  className="w-full h-full object-cover"
                />
              </button>

              {authReady && authUser ? (
                <div className="relative" ref={accountMenuRef}>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      setChromeMenuOpen(false);
                      setAccountMenuOpen((prev) => !prev);
                    }}
                    title={authUser.email || authUser.displayName || "Account"}
                    aria-label="Account menu"
                    className="w-9 h-9 rounded-full bg-[#ff4b4b] text-white text-sm font-bold flex items-center justify-center uppercase shadow-xs ring-2 ring-white hover:bg-[#e83e3e] transition-colors focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/50"
                  >
                    {(authUser.displayName || authUser.email || "U")
                      .trim()
                      .charAt(0)
                      .toUpperCase()}
                  </button>

                  {accountMenuOpen && (
                    <div className="absolute right-0 top-full mt-2 w-56 bg-white border border-gray-200 rounded-xl shadow-xl p-3 z-50 space-y-2.5">
                      <div className="flex items-center gap-2.5 pb-2 border-b border-gray-100">
                        <span className="w-8 h-8 rounded-full bg-[#ff4b4b] text-white text-xs font-bold flex items-center justify-center shrink-0 uppercase">
                          {(authUser.displayName || authUser.email || "U")
                            .trim()
                            .charAt(0)
                            .toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          {authUser.displayName && (
                            <div className="text-xs font-semibold text-gray-900 truncate">
                              {authUser.displayName}
                            </div>
                          )}
                          <div className="text-[11px] text-gray-500 truncate">
                            {authUser.email}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          void signOut(auth);
                        }}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        Sign Out
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalMode("signin")}
                  className="h-9 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium bg-white text-gray-700 border border-gray-300 hover:bg-gray-50 transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5 text-[#ff4b4b]" />
                  Login
                </button>
              )}

              {/* Chrome-style 3-dot corner menu next to the profile logo */}
              <div className="relative" ref={chromeMenuRef}>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    setAccountMenuOpen(false);
                    setChromeMenuOpen((prev) => !prev);
                  }}
                  aria-label="Menu"
                  title="Chrome Menu"
                  className={`h-9 w-8 inline-flex items-center justify-center rounded-full transition-colors ${
                    chromeMenuOpen || settingsOpen
                      ? "bg-gray-200 text-gray-900"
                      : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                  }`}
                >
                  <MoreVertical className="w-4 h-4" />
                </button>

                {chromeMenuOpen && (
                  <div className="absolute right-0 top-full mt-2 w-56 bg-white border border-gray-200 rounded-xl shadow-xl py-1.5 z-50 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setChromeMenuOpen(false);
                        setAccountMenuOpen(false);
                        setSettingsOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-3.5 py-2.5 text-left text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Settings className="w-3.5 h-3.5 text-gray-500" />
                        <span>Settings</span>
                      </span>
                      <span
                        className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                          voiceReplyOn
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-rose-50 text-rose-600"
                        }`}
                      >
                        {voiceReplyOn ? "Voice On" : "Muted"}
                      </span>
                    </button>

                    <div className="my-1 border-t border-gray-100" />

                    {authReady && authUser ? (
                      <button
                        type="button"
                        onClick={() => {
                          setChromeMenuOpen(false);
                          void signOut(auth);
                        }}
                        className="w-full flex items-center gap-2 px-3.5 py-2.5 text-left text-rose-600 hover:bg-rose-50 transition-colors"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Sign Out</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setChromeMenuOpen(false);
                          setAuthModalMode("signin");
                        }}
                        className="w-full flex items-center gap-2 px-3.5 py-2.5 text-left text-gray-700 hover:bg-gray-50 transition-colors"
                      >
                        <LogIn className="w-3.5 h-3.5 text-[#ff4b4b]" />
                        <span>Login</span>
                      </button>
                    )}
                  </div>
                )}

                {settingsOpen && (
                  <div
                    ref={settingsRef}
                    className="absolute right-0 top-full mt-2 w-64 bg-white border border-gray-200 rounded-xl shadow-xl p-3.5 z-50 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-800">
                        Settings
                      </span>
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(false)}
                        aria-label="Close settings"
                        className="text-xs leading-none px-1.5 py-0.5 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                      >
                        ×
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setVoiceReplyOn((prev) => !prev)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium border transition-colors ${
                        voiceReplyOn
                          ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                          : "bg-rose-50 text-rose-800 border-rose-200"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {voiceReplyOn ? (
                          <Volume2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <VolumeX className="w-4 h-4 text-rose-600" />
                        )}
                        {voiceReplyOn ? "Voice Enabled" : "Voice Muted"}
                      </span>
                      <span className="text-[11px] underline">
                        {voiceReplyOn ? "Mute" : "Enable"}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {liveTranscript && !isChatOpen && (
              <div className="max-w-xs px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 truncate">
                Heard: <span className="font-medium">{liveTranscript}</span>
              </div>
            )}
          </div>
        </div>

        <div>
          {/* Main Workspace */}
          <section className="min-w-0 bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-xs">
            {activePage === "Attendance" && (
              <div>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                  <h2 className="text-lg font-semibold text-gray-900">
                    {selectedBatchLabel} Students (Daily Attendance)
                  </h2>
                  {attData.rows.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleBulkStatus("Present")}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                      >
                        Mark All Present
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStatus("Online")}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100"
                      >
                        Mark All Online
                      </button>
                    </div>
                  )}
                </div>

                {attData.rows.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    Intha batch-la students illai. Attendance Report page-la add pannunga.
                  </div>
                ) : (
                  <div>
                    <div className="flex flex-col sm:flex-row gap-3 mb-3">
                      <input
                        type="text"
                        value={attSearch}
                        onChange={(e) => setAttSearch(e.target.value)}
                        placeholder="Search student by Name or ID..."
                        className="flex-1 px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                      />
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          ["All", "Present", "Online", "Absent", "At Risk"] as AttendanceFilter[]
                        ).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setAttFilter(f)}
                            className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                              attFilter === f
                                ? "bg-gray-900 text-white border-gray-900"
                                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                            }`}
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            <th className="px-3 py-2.5 font-medium">Overall %</th>
                            <th className="px-3 py-2.5 font-medium">
                              Yesterday ({attData.yesterday_date})
                            </th>
                            <th className="px-3 py-2.5 font-medium">
                              Today ({attData.today_date})
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {filteredAttRows.map((row) => (
                            <tr key={row.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {row.student_code}
                              </td>
                              <td className="px-3 py-2">
                                <button
                                  type="button"
                                  onClick={() => void openStudentModal(row.student_code)}
                                  className="text-left font-medium text-gray-900 hover:text-[#ff4b4b] hover:underline"
                                >
                                  {row.student_name}
                                </button>
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-md border ${
                                    row.is_at_risk
                                      ? "bg-rose-50 text-rose-700 border-rose-200"
                                      : "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  }`}
                                >
                                  {row.attendance_pct}%
                                </span>
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-md border ${statusBadgeClass(
                                    row.yesterday_status
                                  )}`}
                                >
                                  {row.yesterday_status}
                                </span>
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
                                  className={`px-2.5 py-1.5 text-xs font-medium border rounded-md focus:outline-none focus:ring-2 focus:ring-gray-300 ${statusBadgeClass(
                                    row.today_status
                                  )}`}
                                >
                                  <option value="Present" className="bg-emerald-50 text-emerald-700">
                                    Present
                                  </option>
                                  <option value="Online" className="bg-amber-50 text-amber-700">
                                    Online
                                  </option>
                                  <option value="Absent" className="bg-rose-50 text-rose-700">
                                    Absent
                                  </option>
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
                      Showing: {attCounts.total} Students &nbsp;|&nbsp; Present: {attCounts.p}{" "}
                      &nbsp;|&nbsp; Online: {attCounts.o} &nbsp;|&nbsp; Absent:{" "}
                      {attCounts.a} &nbsp;|&nbsp; Click any student name to view full history.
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
                  <div className="space-y-3">
                    <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                      Intha batch-la students illai. Attendance Report page-la add pannunga.
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setProjSuccess(null);
                        setShowAddProjectForm((prev) => !prev);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <FolderPlus className="w-4 h-4" />
                      Add New Project
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="mb-3">
                      <input
                        type="text"
                        value={projSearch}
                        onChange={(e) => setProjSearch(e.target.value)}
                        placeholder="Search student by Name or ID..."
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
                            <th className="px-3 py-2.5 font-medium">Progress</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {filteredProjRows.map((row) => {
                            const doneCount = projData.weeks.filter(
                              (wk) => row[wk] === "Completed"
                            ).length;
                            const pct =
                              projData.weeks.length > 0
                                ? Math.round((doneCount / projData.weeks.length) * 100)
                                : 0;
                            return (
                              <tr key={row.student_code} className="hover:bg-gray-50/70">
                                <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                  {row.student_code}
                                </td>
                                <td className="px-3 py-2 font-medium text-gray-900">
                                  <button
                                    type="button"
                                    onClick={() => void openStudentModal(row.student_code)}
                                    className="text-left hover:text-[#ff4b4b] hover:underline"
                                  >
                                    {row.student_name}
                                  </button>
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
                                <td className="px-3 py-2 min-w-[90px]">
                                  <div className="flex items-center gap-2">
                                    <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                                      <div
                                        className="h-full bg-indigo-600 rounded-full transition-all"
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                    <span className="text-xs text-gray-600 font-medium">
                                      {doneCount}/{projData.weeks.length}
                                    </span>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setProjSuccess(null);
                          setShowAddProjectForm((prev) => !prev);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                      >
                        <FolderPlus className="w-4 h-4" />
                        Add New Project
                      </button>

                      <button
                        type="button"
                        onClick={handleSaveProjects}
                        className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                      >
                        Save Grid Changes
                      </button>
                    </div>
                  </div>
                )}

                {showAddProjectForm && (
                  <form
                    onSubmit={handleAddProject}
                    className="mt-4 p-4 border border-gray-200 rounded-lg space-y-3 bg-gray-50/40"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-gray-900">
                        Add New Project
                      </h3>
                      <button
                        type="button"
                        onClick={() => setShowAddProjectForm(false)}
                        className="text-xs text-gray-500 hover:text-gray-800"
                      >
                        Cancel
                      </button>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">
                        Project / Week Name
                      </label>
                      <input
                        type="text"
                        value={newProjectTitle}
                        onChange={(e) => setNewProjectTitle(e.target.value)}
                        placeholder="e.g. Week 4 (Cloud Deploy)"
                        required
                        className="w-full max-w-md px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                      >
                        Add Project
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddProjectForm(false)}
                        className="px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {projSuccess && (
                  <div className="mt-3 p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800">
                    {projSuccess}
                  </div>
                )}
              </div>
            )}

            {activePage === "Tasks" && (
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                      <ClipboardList className="w-5 h-5 text-[#ff4b4b]" />
                      {selectedBatchLabel} Daily Tasks &amp; Completion
                    </h2>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Share daily task files, Ma&apos;am&apos;s instructions, and track student completion status.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowGuidelines((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-300 text-gray-700 text-xs font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      {showGuidelines ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      Course Guidelines
                    </button>
                    <button
                      type="button"
                      onClick={openCreateTaskForm}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      <Plus className="w-4 h-4" />
                      Add Daily Task
                    </button>
                  </div>
                </div>

                {showTaskForm && (
                  <form
                    onSubmit={handleSaveTaskForm}
                    className="p-4 border border-gray-200 rounded-xl bg-gray-50/60 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-gray-900">
                        {editingTaskId ? "Edit Daily Task" : "Post Daily Task (Ma'am's Task & File Share)"}
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTaskForm(false);
                          resetTaskForm();
                        }}
                        className="text-xs text-gray-500 hover:text-gray-800"
                      >
                        Cancel
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Task Date
                        </label>
                        <input
                          type="date"
                          value={taskDate}
                          onChange={(e) => setTaskDate(e.target.value)}
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Task Title
                        </label>
                        <input
                          type="text"
                          value={taskTitle}
                          onChange={(e) => setTaskTitle(e.target.value)}
                          placeholder="e.g. REST API & Database Practice Task"
                          required
                          maxLength={160}
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">
                        Ma&apos;am&apos;s Notes (What Students Need to Do)
                      </label>
                      <textarea
                        value={taskNotes}
                        onChange={(e) => setTaskNotes(e.target.value)}
                        rows={3}
                        maxLength={2000}
                        placeholder="Write clear steps: e.g., Complete Exercises 1-3 in the shared file, push code to GitHub, and mark Completed."
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">
                        Share Task File (Optional, max 25 MB)
                      </label>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        <label className="flex-1 flex items-center gap-3 px-3.5 py-2.5 rounded-lg border border-dashed border-gray-300 bg-white hover:border-[#ff4b4b] cursor-pointer transition-colors">
                          <UploadCloud className="w-4 h-4 text-[#ff4b4b] shrink-0" />
                          <span className="text-sm text-gray-700 truncate">
                            {taskFile
                              ? `${taskFile.name} (${(taskFile.size / 1024).toFixed(1)} KB)`
                              : existingTaskFile?.file_name
                              ? `Current file: ${existingTaskFile.file_name} (click to replace)`
                              : "Upload PDF, worksheet, code ZIP, or task guide..."}
                          </span>
                          <input
                            ref={taskFileInputRef}
                            type="file"
                            onChange={handleTaskFileSelect}
                            className="sr-only"
                          />
                        </label>
                        {(taskFile || existingTaskFile) && (
                          <button
                            type="button"
                            onClick={() => {
                              setTaskFile(null);
                              setExistingTaskFile(null);
                              if (taskFileInputRef.current) {
                                taskFileInputRef.current.value = "";
                              }
                            }}
                            className="px-3 py-2 text-xs font-medium text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                          >
                            Remove File
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={isSavingTask}
                        className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors disabled:opacity-50"
                      >
                        {isSavingTask
                          ? "Saving..."
                          : editingTaskId
                          ? "Update Daily Task"
                          : "Post Daily Task"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTaskForm(false);
                          resetTaskForm();
                        }}
                        className="px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {taskError && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800">
                    {taskError}
                  </div>
                )}

                {taskSuccess && (
                  <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
                    <span>{taskSuccess}</span>
                  </div>
                )}

                {/* Posted Daily Task Cards with Ma'am's Notes & Shared File */}
                {taskGrid.tasks.length === 0 ? (
                  <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                    No daily tasks posted for this batch yet. Click &quot;Add Daily Task&quot; to share today&apos;s file and instructions.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {taskGrid.tasks.map((task) => (
                      <div
                        key={task.task_id}
                        className="p-4 border border-gray-200 rounded-xl bg-gray-50/40 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-rose-50 text-[#ff4b4b] border border-rose-200 mb-1.5">
                                <Calendar className="w-3 h-3" />
                                {task.task_date}
                              </span>
                              <h3 className="text-sm font-semibold text-gray-900">
                                {task.title}
                              </h3>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => openEditTaskForm(task)}
                                aria-label={`Edit ${task.title}`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-white border border-gray-300 text-gray-700 rounded hover:bg-gray-50"
                              >
                                <Pencil className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteTask(task)}
                                aria-label={`Delete ${task.title}`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-white border border-rose-200 text-rose-700 rounded hover:bg-rose-50"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          {task.notes && (
                            <div className="text-xs text-gray-700 bg-white border border-gray-200/80 rounded-lg p-2.5 whitespace-pre-wrap leading-relaxed">
                              <span className="font-semibold text-gray-900 block mb-0.5">
                                Ma&apos;am&apos;s Notes:
                              </span>
                              {task.notes}
                            </div>
                          )}
                        </div>

                        {task.file_name && task.download_url && (
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-200/70">
                            <div className="flex items-center gap-1.5 text-xs text-gray-600 min-w-0">
                              <Paperclip className="w-3.5 h-3.5 text-[#ff4b4b] shrink-0" />
                              <span className="truncate font-medium">{task.file_name}</span>
                            </div>
                            <a
                              href={task.download_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              download={task.file_name}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-gray-300 text-gray-800 rounded-md hover:bg-gray-50 shrink-0"
                            >
                              <ExternalLink className="w-3 h-3" />
                              Open File
                            </a>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Student Task Completion Tracker Grid (mirrors Projects page grid) */}
                {taskGrid.tasks.length > 0 && (
                  <div className="pt-2 border-t border-gray-200">
                    <h3 className="text-base font-semibold text-gray-900 mb-3">
                      Student Task Completion Tracker
                    </h3>

                    {taskGrid.rows.length === 0 ? (
                      <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                        Intha batch-la students illai. Attendance Report page-la add pannunga.
                      </div>
                    ) : (
                      <div>
                        <div className="mb-3">
                          <input
                            type="text"
                            value={taskSearch}
                            onChange={(e) => setTaskSearch(e.target.value)}
                            placeholder="Search student by Name or ID..."
                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                          />
                        </div>

                        <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                          <table className="w-full text-sm text-left">
                            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                              <tr>
                                <th className="px-3 py-2.5 font-medium">Student ID</th>
                                <th className="px-3 py-2.5 font-medium">Student Name</th>
                                {taskGrid.tasks.map((task) => (
                                  <th key={task.task_id} className="px-3 py-2.5 font-medium min-w-[155px]">
                                    <div className="text-gray-900 truncate max-w-[190px]" title={task.title}>
                                      {task.title}
                                    </div>
                                    <div className="text-[11px] font-normal text-gray-500">
                                      {task.task_date}
                                    </div>
                                  </th>
                                ))}
                                <th className="px-3 py-2.5 font-medium">Progress</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {filteredTaskRows.map((row) => {
                                const doneCount = taskGrid.tasks.filter(
                                  (t) => row[t.task_id] === "Completed"
                                ).length;
                                const pct =
                                  taskGrid.tasks.length > 0
                                    ? Math.round((doneCount / taskGrid.tasks.length) * 100)
                                    : 0;
                                return (
                                  <tr key={row.student_code} className="hover:bg-gray-50/70">
                                    <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                      {row.student_code}
                                    </td>
                                    <td className="px-3 py-2 font-medium text-gray-900">
                                      <button
                                        type="button"
                                        onClick={() => void openStudentModal(row.student_code)}
                                        className="text-left hover:text-[#ff4b4b] hover:underline"
                                      >
                                        {row.student_name}
                                      </button>
                                    </td>
                                    {taskGrid.tasks.map((task) => {
                                      const cellStatus = (row[task.task_id] ||
                                        "Not Started") as TaskCompletionStatus;
                                      return (
                                        <td key={task.task_id} className="px-3 py-2">
                                          <select
                                            value={cellStatus}
                                            onChange={(e) => {
                                              const val = e.target.value as TaskCompletionStatus;
                                              setTaskGrid((prev) => ({
                                                ...prev,
                                                rows: prev.rows.map((r) =>
                                                  r.student_code === row.student_code
                                                    ? { ...r, [task.task_id]: val }
                                                    : r
                                                ),
                                              }));
                                            }}
                                            className={`px-2.5 py-1.5 text-xs font-medium border rounded-md ${statusBadgeClass(
                                              cellStatus
                                            )}`}
                                          >
                                            <option value="Completed" className="bg-white text-emerald-700">
                                              Completed
                                            </option>
                                            <option value="In Progress" className="bg-white text-amber-700">
                                              In Progress
                                            </option>
                                            <option value="Not Started" className="bg-white text-rose-700">
                                              Not Started
                                            </option>
                                          </select>
                                        </td>
                                      );
                                    })}
                                    <td className="px-3 py-2 min-w-[95px]">
                                      <div className="flex items-center gap-2">
                                        <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                                          <div
                                            className="h-full bg-indigo-600 rounded-full transition-all"
                                            style={{ width: `${pct}%` }}
                                          />
                                        </div>
                                        <span className="text-xs text-gray-600 font-medium">
                                          {doneCount}/{taskGrid.tasks.length}
                                        </span>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={openCreateTaskForm}
                            className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                          >
                            <FileText className="w-4 h-4" />
                            Add Daily Task
                          </button>

                          <button
                            type="button"
                            onClick={handleSaveTaskCompletions}
                            className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                          >
                            Save Task Grid
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {showGuidelines && (
                  <div className="p-4 border border-gray-200 rounded-xl bg-gray-50 space-y-2">
                    <h3 className="text-sm font-semibold text-gray-900">
                      Official Course &amp; Project Guidelines
                    </h3>
                    <ul className="list-disc pl-5 text-sm text-gray-700 space-y-1.5">
                      {guidelines.map((rule, idx) => (
                        <li key={idx}>{rule}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {activePage === "Attendance Report" && (
              <div>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                  <h2 className="text-lg font-semibold text-gray-900">
                    {selectedBatchLabel} (Attendance Report &amp; Summary)
                  </h2>

                  {attReport.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleExportAttendanceCsv()}
                      className="self-end sm:self-auto inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Export CSV
                    </button>
                  )}
                </div>

                {attReport.length === 0 ? (
                  <div className="space-y-3">
                    <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
                      Attendance report data illai.
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setStudentTargetBatchId(selectedBatchId);
                        setAttReportSuccess(null);
                        setShowManageStudents(false);
                        setShowAddStudentForm((prev) => !prev);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                    >
                      <UserPlus className="w-4 h-4" />
                      Add New Student
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="overflow-x-auto border border-gray-200 rounded-lg mb-3">
                      <table className="w-full text-sm text-left whitespace-nowrap">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            {(attReport[0]?.daily_records || []).map((day) => (
                              <th
                                key={day.att_date}
                                title={day.att_date}
                                className="px-3 py-2.5 font-medium text-center"
                              >
                                {day.day_label}
                              </th>
                            ))}
                            <th className="px-3 py-2.5 font-medium text-center">Present</th>
                            <th className="px-3 py-2.5 font-medium text-center">Online</th>
                            <th className="px-3 py-2.5 font-medium text-center">Absent</th>
                            <th className="px-3 py-2.5 font-medium text-center">Total</th>
                            <th className="px-3 py-2.5 font-medium text-right">Attendance %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {attReport.map((r) => (
                            <tr key={r.student_code} className="hover:bg-gray-50/70">
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {r.student_code}
                              </td>
                              <td className="px-3 py-2">
                                <button
                                  type="button"
                                  onClick={() => void openStudentModal(r.student_code)}
                                  className="text-left font-medium text-gray-900 hover:text-[#ff4b4b] hover:underline"
                                >
                                  {r.student_name}
                                </button>
                              </td>
                              {(r.daily_records || []).map((day) => (
                                <td key={day.att_date} className="px-3 py-2 text-center">
                                  {day.att_status ? (
                                    <span
                                      className={`inline-flex px-2 py-0.5 text-[11px] font-medium rounded-md border ${statusBadgeClass(
                                        day.att_status
                                      )}`}
                                    >
                                      {day.att_status}
                                    </span>
                                  ) : (
                                    <span className="text-xs text-gray-400">-</span>
                                  )}
                                </td>
                              ))}
                              <td className="px-3 py-2 text-center font-medium text-emerald-700">
                                {r.present_count}
                              </td>
                              <td className="px-3 py-2 text-center font-medium text-amber-700">
                                {r.online_count}
                              </td>
                              <td className="px-3 py-2 text-center font-medium text-rose-700">
                                {r.absent_count}
                              </td>
                              <td className="px-3 py-2 text-center text-gray-800">
                                {r.total_days}
                              </td>
                              <td className="px-3 py-2 text-right font-semibold">
                                <span
                                  className={
                                    r.is_at_risk ? "text-rose-700" : "text-emerald-700"
                                  }
                                >
                                  {r.attendance_pct}%
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setStudentTargetBatchId(selectedBatchId);
                          setAttReportSuccess(null);
                          setShowManageStudents(false);
                          setShowAddStudentForm((prev) => !prev);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                      >
                        <UserPlus className="w-4 h-4" />
                        Add New Student
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAttReportSuccess(null);
                          setShowAddStudentForm(false);
                          setShowManageStudents((prev) => !prev);
                        }}
                        className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border transition-colors ${
                          showManageStudents
                            ? "bg-gray-900 text-white border-gray-900"
                            : "bg-white border-gray-300 text-gray-800 hover:bg-gray-50"
                        }`}
                      >
                        <Pencil className="w-4 h-4" />
                        Manage Students
                      </button>
                    </div>
                  </div>
                )}

                {showAddStudentForm && (
                  <form
                    onSubmit={handleAddStudent}
                    className="mt-4 p-4 border border-gray-200 rounded-lg space-y-4 bg-gray-50/40"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-gray-900">
                        Add New Student
                      </h3>
                      <button
                        type="button"
                        onClick={() => setShowAddStudentForm(false)}
                        className="text-xs text-gray-500 hover:text-gray-800"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          Student ID
                        </label>
                        <input
                          type="text"
                          value={studentCode}
                          onChange={(e) => setStudentCode(e.target.value)}
                          placeholder="STU113"
                          required
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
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
                          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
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
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="px-4 py-2 bg-[#ff4b4b] text-white text-sm font-medium rounded-lg hover:bg-[#e03e3e] transition-colors"
                      >
                        Add Student
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddStudentForm(false)}
                        className="px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {showManageStudents && attReport.length > 0 && (
                  <div className="mt-4 overflow-x-auto border border-gray-200 rounded-lg">
                    <div className="flex items-center justify-between px-3 py-2.5 bg-gray-50 border-b border-gray-200">
                      <h3 className="text-sm font-semibold text-gray-900">
                        Manage Students (Edit / Delete)
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStudentCode(null);
                          setShowManageStudents(false);
                        }}
                        className="text-xs text-gray-500 hover:text-gray-800"
                      >
                        Close
                      </button>
                    </div>
                    <table className="w-full text-sm text-left">
                      <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                        <tr>
                          <th className="px-3 py-2.5 font-medium">Student ID</th>
                          <th className="px-3 py-2.5 font-medium">Student Name</th>
                          <th className="px-3 py-2.5 font-medium">Batch</th>
                          <th className="px-3 py-2.5 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {attReport.map((st) => {
                          const isEditing = editingStudentCode === st.student_code;
                          return (
                            <tr key={st.student_code}>
                              <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                {st.student_code}
                              </td>
                              <td className="px-3 py-2">
                                {isEditing ? (
                                  <input
                                    type="text"
                                    value={editingStudentName}
                                    onChange={(e) => setEditingStudentName(e.target.value)}
                                    className="px-2 py-1 text-sm border border-gray-300 rounded w-full"
                                  />
                                ) : (
                                  st.student_name
                                )}
                              </td>
                              <td className="px-3 py-2">
                                {isEditing ? (
                                  <select
                                    value={editingStudentBatchId}
                                    onChange={(e) =>
                                      setEditingStudentBatchId(Number(e.target.value))
                                    }
                                    className="px-2 py-1 text-sm border border-gray-300 rounded bg-white"
                                  >
                                    {batches.map((b) => (
                                      <option key={b.batch_id} value={b.batch_id}>
                                        {b.batch_name}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  selectedBatchLabel
                                )}
                              </td>
                              <td className="px-3 py-2 text-right space-x-2">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleUpdateStudent(st.student_code)
                                      }
                                      className="px-2.5 py-1 text-xs bg-[#ff4b4b] text-white rounded"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingStudentCode(null)}
                                      className="px-2.5 py-1 text-xs border border-gray-300 rounded"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingStudentCode(st.student_code);
                                        setEditingStudentName(st.student_name);
                                        setEditingStudentBatchId(selectedBatchId);
                                      }}
                                      aria-label="Edit student"
                                      className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50"
                                    >
                                      <Pencil className="w-3 h-3" /> Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleDeleteStudent(
                                          st.student_code,
                                          st.student_name
                                        )
                                      }
                                      aria-label="Delete student"
                                      className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-rose-200 text-rose-700 rounded hover:bg-rose-50"
                                    >
                                      <Trash2 className="w-3 h-3" /> Delete
                                    </button>
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {attReportSuccess && (
                  <div className="mt-3 p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800">
                    {attReportSuccess}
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
                      <table className="w-full text-sm text-left whitespace-nowrap">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">Student ID</th>
                            <th className="px-3 py-2.5 font-medium">Student Name</th>
                            {(projReport[0]?.weeks || ["Week 1", "Week 2", "Week 3"]).map((wk) => (
                              <th key={wk} className="px-3 py-2.5 font-medium">
                                {wk}
                              </th>
                            ))}
                            <th className="px-3 py-2.5 font-medium">Completed</th>
                            <th className="px-3 py-2.5 font-medium">Completion %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {projReport.map((r) => {
                            const reportWeeks =
                              r.weeks ||
                              projReport[0]?.weeks || ["Week 1", "Week 2", "Week 3"];
                            return (
                              <tr key={r.student_code} className="hover:bg-gray-50/70">
                                <td className="px-3 py-2 font-mono text-xs text-gray-700">
                                  {r.student_code}
                                </td>
                                <td className="px-3 py-2">
                                  <button
                                    type="button"
                                    onClick={() => void openStudentModal(r.student_code)}
                                    className="text-left font-medium text-gray-900 hover:text-[#ff4b4b] hover:underline"
                                  >
                                    {r.student_name}
                                  </button>
                                </td>
                                {reportWeeks.map((wk, idx) => {
                                  const stVal =
                                    r.project_statuses?.[wk] ??
                                    (idx === 0
                                      ? r["Week 1"]
                                      : idx === 1
                                      ? r["Week 2"]
                                      : idx === 2
                                      ? r["Week 3"]
                                      : "Not Started");
                                  return (
                                    <td key={wk} className="px-3 py-2">
                                      <span
                                        className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-md border ${statusBadgeClass(
                                          stVal
                                        )}`}
                                      >
                                        {stVal}
                                      </span>
                                    </td>
                                  );
                                })}
                                <td className="px-3 py-2">{r.completed_count}</td>
                                <td className="px-3 py-2 font-medium">{r.completion_pct}%</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleExportProjectCsv()}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 text-sm font-medium rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Export CSV
                    </button>
                  </div>
                )}
              </div>
            )}

            {activePage === "Files" && (
              <FirebaseFilesPanel
                authReady={authReady}
                user={authUser}
                batches={batches}
                selectedBatchId={selectedBatchId}
                onOpenAuth={(mode) => setAuthModalMode(mode)}
              />
            )}
          </section>
        </div>
      </main>

      {/* Chat Mode Right-Side Popup */}
      {isChatOpen && (
        <ChatPanel
          chatHistory={chatHistory}
          voiceReplyOn={voiceReplyOn}
          showRobot={showRobot}
          isSending={isSending}
          isListeningMode={isListeningMode}
          listeningActive={listeningActive}
          liveTranscript={liveTranscript}
          isRecording={isRecording}
          isTranscribing={isTranscribing}
          voiceError={voiceError}
          onSendCommand={sendChatCommand}
          onToggleListening={handleToggleListening}
          onToggleRecording={() => void handleToggleRecording()}
          onToggleRobot={() => setShowRobot((prev) => !prev)}
          onClose={() => setIsChatOpen(false)}
        />
      )}

      {/* Email/Password & Google Authentication Modal */}
      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          onClose={() => setAuthModalMode(null)}
        />
      )}

      {/* Add / Edit Batch Modal triggered from Batch Dropdown */}
      {batchModalMode && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setBatchModalMode(null)}
        >
          <div
            className="w-full max-w-md bg-white border border-gray-200 rounded-2xl shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {batchModalMode === "add" ? "Add New Batch" : "Edit Existing Batch"}
              </h3>
              <button
                type="button"
                onClick={() => setBatchModalMode(null)}
                aria-label="Close batch dialog"
                className="text-sm text-gray-400 hover:text-gray-700 px-1.5 py-0.5 rounded hover:bg-gray-100"
              >
                ×
              </button>
            </div>

            {batchModalMode === "add" ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newBatchName.trim() || !newBatchTiming.trim()) return;
                  const res = await fetch("/api/batches", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      batch_name: newBatchName.trim(),
                      timing: newBatchTiming.trim(),
                    }),
                  });
                  if (res.ok) {
                    const data = await res.json();
                    if (data?.batch_id) {
                      setSelectedBatchId(Number(data.batch_id));
                    }
                  }
                  setNewBatchName("");
                  setNewBatchTiming("");
                  setBatchModalMode(null);
                  triggerRefresh();
                }}
                className="space-y-3"
              >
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
                    autoFocus
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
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
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setBatchModalMode(null)}
                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-medium text-white bg-[#ff4b4b] rounded-lg hover:bg-[#e03e3e]"
                  >
                    Save Batch
                  </button>
                </div>
              </form>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!editBatchName.trim() || !editBatchTiming.trim()) return;
                  await fetch(`/api/batches/${modalEditBatchId}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      batch_name: editBatchName.trim(),
                      timing: editBatchTiming.trim(),
                    }),
                  });
                  setSelectedBatchId(modalEditBatchId);
                  setBatchModalMode(null);
                  triggerRefresh();
                }}
                className="space-y-3"
              >
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Select Batch to Edit
                  </label>
                  <select
                    value={modalEditBatchId}
                    onChange={(e) => {
                      const nextId = Number(e.target.value);
                      const found = batches.find((b) => b.batch_id === nextId);
                      setModalEditBatchId(nextId);
                      setEditBatchName(found?.batch_name || "");
                      setEditBatchTiming(found?.timing || "");
                    }}
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                  >
                    {batches.map((b) => (
                      <option key={b.batch_id} value={b.batch_id}>
                        {b.batch_name} ({b.timing})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Batch Name
                  </label>
                  <input
                    type="text"
                    value={editBatchName}
                    onChange={(e) => setEditBatchName(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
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
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setBatchModalMode(null)}
                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-medium text-white bg-[#ff4b4b] rounded-lg hover:bg-[#e03e3e]"
                  >
                    Update Batch
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Power BI Landscape Student Analytics Modal */}
      {selectedStudentDetail && (
        <StudentAnalyticsModal
          student={selectedStudentDetail}
          onClose={() => setSelectedStudentDetail(null)}
        />
      )}

      {/* Flying Jet-Rocket Robot Overlay */}
      {showRobot &&
        robotFlight.stage !== "idle" &&
        robotFlight.startRect &&
        robotFlight.hoverRect && (
          <div
            className="fixed z-50 pointer-events-none"
            style={{
              left: robotFlight.startRect.left,
              top: robotFlight.startRect.top,
              width: robotFlight.startRect.width,
              height: robotFlight.startRect.height,
              transformOrigin: "top left",
              transition:
                robotFlight.stage === "flying_up"
                  ? "transform 1180ms cubic-bezier(0.22, 1, 0.36, 1)"
                  : robotFlight.stage === "returning"
                  ? "transform 1200ms cubic-bezier(0.4, 0, 0.2, 1)"
                  : robotFlight.stage === "igniting"
                  ? "transform 300ms ease-out"
                  : "transform 320ms ease-out",
              transform: (() => {
                const dx = robotFlight.hoverRect.left - robotFlight.startRect.left;
                const dy = robotFlight.hoverRect.top - robotFlight.startRect.top;
                if (robotFlight.stage === "igniting") {
                  return "translate3d(0px, 4px, 0) scale(0.97, 1.03)";
                }
                if (robotFlight.stage === "flying_up") {
                  return `translate3d(${dx}px, ${dy}px, 0) scale(0.84) rotate(-5deg)`;
                }
                if (robotFlight.stage === "touching") {
                  return `translate3d(${dx}px, ${dy}px, 0) scale(0.84) rotate(0deg)`;
                }
                if (robotFlight.stage === "returning") {
                  return "translate3d(0px, 0px, 0) scale(1) rotate(4deg)";
                }
                return "translate3d(0px, 0px, 0) scale(1) rotate(0deg)";
              })(),
            }}
          >
            <RobotMascot
              expression={robotExpression}
              isBlinking={robotBlinking}
              isWaving={false}
              isSleeping={!isListeningMode}
              flightStage={robotFlight.stage}
              speechBubble={null}
              isIdleAlive={false}
            />
          </div>
        )}
    </div>
  );
}

export default App;
