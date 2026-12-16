import React, { useEffect, useRef, useState } from "react";
import { Mic, Send, Square, Volume2 } from "lucide-react";
import { ChatMessage, NavPage } from "../types";

interface ChatPanelProps {
  selectedBatchId: number;
  onNavigate: (page: NavPage) => void;
  onSwitchBatch: (batchId: number) => void;
  onDataMutated: () => void;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  selectedBatchId,
  onNavigate,
  onSwitchBatch,
  onDataMutated,
}) => {
  const [voiceReplyOn, setVoiceReplyOn] = useState(true);
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistory]);

  const playTts = async (text: string) => {
    try {
      const resp = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data.audioBase64) {
        const mime = data.mimeType || "audio/wav";
        setAudioSrc(`data:${mime};base64,${data.audioBase64}`);
      }
    } catch {
      // Non-blocking TTS failure
    }
  };

  const sendChatCommand = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || isSending) return;

    const recentHistory = chatHistory.slice(-4);
    setChatHistory((prev) => [...prev, { role: "user", content: trimmed }]);
    setInputText("");
    setIsSending(true);
    setAudioSrc(null);

    try {
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batch_id: selectedBatchId,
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

      if (voiceReplyOn && reply) {
        void playTts(reply);
      }

      if (data.navigate_to) {
        onNavigate(data.navigate_to as NavPage);
      }
      if (data.switch_batch_id) {
        onSwitchBatch(Number(data.switch_batch_id));
      }
      onDataMutated();
    } catch (err: any) {
      const errMsg = `Error connecting to backend/LLM: ${err?.message || err}`;
      setChatHistory((prev) => [...prev, { role: "assistant", content: errMsg }]);
    } finally {
      setIsSending(false);
    }
  };

  const handleToggleRecording = async () => {
    setVoiceError(null);

    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    try {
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
        if (audioBlob.size === 0) return;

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
            await sendChatCommand(spokenText);
          }
        } catch (err: any) {
          setVoiceError(`Voice error: ${err?.message || err}`);
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch (err: any) {
      setVoiceError(`Microphone access error: ${err?.message || err}`);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendChatCommand(inputText);
  };

  return (
    <div className="flex flex-col border border-gray-200 rounded-xl bg-white p-4 shadow-xs">
      <h3 className="text-lg font-semibold text-gray-900 mb-3">
        AI Voice &amp; Chat Assistant
      </h3>

      <label className="inline-flex items-center gap-2.5 cursor-pointer mb-3 select-none">
        <input
          type="checkbox"
          checked={voiceReplyOn}
          onChange={(e) => setVoiceReplyOn(e.target.checked)}
          className="sr-only peer"
        />
        <div className="w-9 h-5 bg-gray-300 rounded-full peer peer-checked:bg-[#ff4b4b] relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-4" />
        <span className="text-sm text-gray-700 flex items-center gap-1.5">
          <Volume2 className="w-4 h-4 text-gray-500" />
          Voice Response (Audio)
        </span>
      </label>

      <div className="h-[360px] overflow-y-auto border border-gray-200 rounded-lg p-3 bg-gray-50 space-y-3 mb-3">
        {chatHistory.length === 0 && (
          <p className="text-sm text-gray-400 text-center mt-12">
            Ask about attendance, projects, guidelines, or give voice/chat commands.
          </p>
        )}
        {chatHistory.map((msg, idx) => (
          <div
            key={idx}
            className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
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
          <div className="text-xs text-gray-500 italic">Thinking...</div>
        )}
        <div ref={chatEndRef} />
      </div>

      {audioSrc && voiceReplyOn && (
        <audio
          key={audioSrc}
          src={audioSrc}
          controls
          autoPlay
          className="w-full h-9 mb-3"
        />
      )}

      <div className="mb-3">
        <button
          type="button"
          onClick={handleToggleRecording}
          disabled={isTranscribing || isSending}
          className={`w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
            isRecording
              ? "bg-red-50 border-red-400 text-red-700"
              : "bg-gray-50 border-gray-300 text-gray-700 hover:bg-gray-100"
          } disabled:opacity-50`}
        >
          {isRecording ? (
            <>
              <Square className="w-4 h-4 fill-red-600 text-red-600" />
              Stop Recording
            </>
          ) : isTranscribing ? (
            <span>Listening &amp; processing voice...</span>
          ) : (
            <>
              <Mic className="w-4 h-4" />
              Speak command (Mic)
            </>
          )}
        </button>
        {voiceError && (
          <p className="mt-1.5 text-xs text-red-600">{voiceError}</p>
        )}
      </div>

      <form onSubmit={handleFormSubmit} className="flex gap-2">
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Type or speak command..."
          disabled={isSending}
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
