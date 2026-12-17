import React, { useEffect, useRef, useState } from "react";
import { Bot, Mic, MicOff, Send, Square, Volume2, VolumeX, X } from "lucide-react";
import { ChatMessage } from "../types";

interface ChatPanelProps {
  chatHistory: ChatMessage[];
  voiceReplyOn: boolean;
  showRobot: boolean;
  isSending: boolean;
  isListeningMode: boolean;
  listeningActive: boolean;
  liveTranscript: string;
  isRecording: boolean;
  isTranscribing: boolean;
  voiceError: string | null;
  onSendCommand: (text: string) => Promise<void>;
  onToggleListening: () => void;
  onToggleRecording: () => void;
  onToggleRobot: () => void;
  onClose: () => void;
}

const QUICK_PROMPTS = [
  "Who is below 75%?",
  "Who completed today's task?",
  "Minimum attendance rule?",
  "Open Tasks",
];

export const ChatPanel: React.FC<ChatPanelProps> = ({
  chatHistory,
  voiceReplyOn,
  showRobot,
  isSending,
  isListeningMode,
  listeningActive,
  liveTranscript,
  isRecording,
  isTranscribing,
  voiceError,
  onSendCommand,
  onToggleListening,
  onToggleRecording,
  onToggleRobot,
  onClose,
}) => {
  const [inputText, setInputText] = useState("");

  const chatContainerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingFocusRef = useRef(false);

  useEffect(() => {
    const el = chatContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chatHistory, isSending]);

  useEffect(() => {
    if (!isSending && !isTranscribing && pendingFocusRef.current) {
      pendingFocusRef.current = false;
      const focusInput = () => inputRef.current?.focus({ preventScroll: true });
      focusInput();
      requestAnimationFrame(focusInput);
      const timer = window.setTimeout(focusInput, 60);
      return () => window.clearTimeout(timer);
    }
  }, [isSending, isTranscribing]);

  const handleSubmitText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isSending) return;
    pendingFocusRef.current = true;
    setInputText("");
    inputRef.current?.focus({ preventScroll: true });
    void onSendCommand(trimmed);
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleSubmitText(inputText);
  };

  return (
    <div className="fixed top-20 right-4 sm:right-6 z-40 w-[calc(100vw-2rem)] sm:w-[405px] flex flex-col border border-gray-200 rounded-xl bg-white p-4 shadow-2xl">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2">
          <img
            src="/assets/aistudio/image_3ac533a1.png"
            alt="Chat AI Assistant"
            className="w-7 h-7 rounded-full object-cover border border-cyan-400/60 shadow-2xs"
          />
          AI Voice &amp; Chat Assistant
        </h3>
        <div className="flex items-center gap-2">
          <span
            className="text-xs text-gray-500 flex items-center gap-1"
            title={voiceReplyOn ? "Voice Enabled" : "Voice Muted"}
          >
            {voiceReplyOn ? (
              <Volume2 className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-rose-500" />
            )}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat popup"
            className="p-1 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 mb-3">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={isSending}
            onClick={() => handleSubmitText(q)}
            className="text-xs px-2.5 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 transition-colors disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <div
        ref={chatContainerRef}
        className="h-[320px] overflow-y-auto border border-gray-200 rounded-lg p-3 bg-gray-50 space-y-3 mb-3"
      >
        {chatHistory.length === 0 && (
          <div className="flex flex-col items-center justify-center text-center mt-8 px-2">
            <img
              src="/assets/aistudio/image_3ac533a1.png"
              alt="Chat AI Assistant"
              className="w-16 h-16 rounded-full object-cover border-2 border-cyan-400/60 shadow-md mb-3"
            />
            <p className="text-sm text-gray-500">
              Ask in English or Tanglish about attendance, at-risk students, projects, or course rules.
            </p>
          </div>
        )}
        {chatHistory.map((msg, idx) => (
          <div
            key={idx}
            className={`flex items-end gap-2 ${
              msg.role === "user" ? "justify-end" : "justify-start"
            }`}
          >
            {msg.role === "assistant" && (
              <img
                src="/assets/aistudio/image_3ac533a1.png"
                alt="AI"
                className="w-7 h-7 rounded-full object-cover border border-cyan-400/60 shrink-0"
              />
            )}
            <div
              className={`max-w-[80%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
                msg.role === "user"
                  ? "bg-[#ff4b4b] text-white"
                  : "bg-white border border-gray-200 text-gray-800"
              }`}
            >
              {msg.content}
            </div>
          </div>
        ))}
        {isSending && (
          <div className="flex items-center gap-2">
            <img
              src="/assets/aistudio/image_3ac533a1.png"
              alt="AI"
              className="w-7 h-7 rounded-full object-cover border border-cyan-400/60 shrink-0 animate-pulse"
            />
            <div className="text-xs text-gray-500 italic bg-white border border-gray-200 rounded-lg px-3 py-1.5">
              Thinking...
            </div>
          </div>
        )}
      </div>

      <div className="mb-3 space-y-1.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              pendingFocusRef.current = true;
              onToggleListening();
            }}
            disabled={isTranscribing || isRecording}
            className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors ${
              isListeningMode && listeningActive
                ? "bg-emerald-50 border-emerald-400 text-emerald-800 hover:bg-emerald-100"
                : isListeningMode
                ? "bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100"
                : "bg-gray-50 border-gray-300 text-gray-700 hover:bg-gray-100"
            } disabled:opacity-50`}
          >
            {isListeningMode && listeningActive ? (
              <>
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping shrink-0" />
                <Mic className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">Listening On</span>
              </>
            ) : isListeningMode ? (
              <>
                <Mic className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="truncate">Resume Mic</span>
              </>
            ) : (
              <>
                <MicOff className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                <span className="truncate">Listening Off</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              pendingFocusRef.current = true;
              onToggleRecording();
            }}
            disabled={isTranscribing || isSending}
            title={
              isRecording
                ? "Stop voice recording and send"
                : "Record a voice clip directly"
            }
            className={`shrink-0 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors ${
              isRecording
                ? "bg-red-50 border-red-400 text-red-700 animate-pulse"
                : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
            } disabled:opacity-50`}
          >
            {isRecording ? (
              <>
                <Square className="w-3.5 h-3.5 fill-red-600 text-red-600" />
                Stop
              </>
            ) : isTranscribing ? (
              <span>Sending...</span>
            ) : (
              <>
                <Mic className="w-3.5 h-3.5 text-[#ff4b4b]" />
                Record
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              pendingFocusRef.current = true;
              onToggleRobot();
            }}
            title={
              showRobot
                ? "Robot is visible on page (Click to turn Off)"
                : "Robot is hidden from page (Click to turn On)"
            }
            aria-label="Toggle Robot visibility"
            className={`shrink-0 inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
              showRobot
                ? "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700"
                : "bg-gray-100 text-gray-600 border-gray-300 hover:bg-gray-200"
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>{showRobot ? "On" : "Off"}</span>
          </button>
        </div>

        {liveTranscript && (
          <div className="px-2.5 py-1 rounded-md bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-900 truncate">
            Heard: <span className="font-medium">{liveTranscript}</span>
          </div>
        )}

        {voiceError && (
          <p className="text-xs text-red-600">{voiceError}</p>
        )}
      </div>

      <form onSubmit={handleFormSubmit} className="flex gap-2">
        <input
          ref={inputRef}
          autoFocus
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Type or speak command..."
          readOnly={isSending}
          className="flex-1 px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#ff4b4b]/30 focus:border-[#ff4b4b]"
        />
        <button
          type="submit"
          disabled={isSending || !inputText.trim()}
          aria-label="Send message"
          className="px-3 py-2 bg-[#ff4b4b] text-white rounded-lg hover:bg-[#e03e3e] disabled:opacity-50 transition-colors"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
