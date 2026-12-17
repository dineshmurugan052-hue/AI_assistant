import React, { useEffect, useRef } from "react";
import dineIdleImg from "../assets/images/dine_robot_idle_clean.png";
import dineWaveImg from "../assets/images/dine_robot_wave_clean.png";
import dineSleepImg from "../assets/images/dine_robot_sleep_clean.png";
import dineScaredImg from "../assets/images/dine_robot_scared_clean.png";

export type RobotFlightStage =
  | "idle"
  | "igniting"
  | "flying_up"
  | "touching"
  | "returning"
  | "settling";

export type RobotExpression = "normal" | "happy" | "excited" | "scared";

interface RobotMascotProps {
  expression: RobotExpression;
  isBlinking: boolean;
  isWaving: boolean;
  isSleeping?: boolean;
  flightStage?: RobotFlightStage;
  speechBubble?: string | null;
  isIdleAlive?: boolean;
  onClick?: () => void;
  onDoubleTouch?: () => void;
}

export const RobotMascot: React.FC<RobotMascotProps> = ({
  expression,
  isBlinking,
  isWaving,
  isSleeping = false,
  flightStage = "idle",
  speechBubble,
  isIdleAlive = false,
  onClick,
  onDoubleTouch,
}) => {
  const lastTapTimeRef = useRef<number>(0);
  const singleTapTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
      }
    };
  }, []);

  const isFlyingPose =
    flightStage === "igniting" ||
    flightStage === "flying_up" ||
    flightStage === "returning";
  const isTurnPressPose = flightStage === "touching";
  const isScaredPose =
    expression === "scared" && !isFlyingPose && !isTurnPressPose;
  const isSleepPose =
    isSleeping && !isScaredPose && !isFlyingPose && !isTurnPressPose;
  const isWavePose =
    !isScaredPose &&
    !isSleepPose &&
    !isFlyingPose &&
    !isTurnPressPose &&
    (isWaving || expression === "happy");
  const isStandingPose =
    !isScaredPose &&
    !isSleepPose &&
    !isFlyingPose &&
    !isTurnPressPose &&
    !isWavePose;

  const handleInteractionClick = () => {
    if (!onClick && !onDoubleTouch) return;
    if (!onDoubleTouch) {
      onClick?.();
      return;
    }

    const now = Date.now();
    if (now - lastTapTimeRef.current < 360) {
      lastTapTimeRef.current = 0;
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      onDoubleTouch();
      return;
    }

    lastTapTimeRef.current = now;
    if (singleTapTimerRef.current) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      onClick?.();
    }, 260);
  };

  const hasInteraction = Boolean(onClick || onDoubleTouch);

  return (
    <div
      onClick={handleInteractionClick}
      role={hasInteraction ? "button" : undefined}
      tabIndex={hasInteraction ? 0 : undefined}
      onKeyDown={
        hasInteraction
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      title={
        hasInteraction
          ? isSleeping
            ? "Double-tap Dine Robot to wake up!"
            : "Click Dine Robot to say Hi!"
          : undefined
      }
      className={`relative inline-block w-full aspect-[3/4] select-none touch-manipulation ${
        hasInteraction ? "cursor-pointer" : ""
      } ${
        isIdleAlive && !isSleepPose && !isScaredPose ? "animate-robot-breathe" : ""
      }`}
    >
      {/* Speech Bubble ("Hi!" on greeting/click, or startled exclamation) */}
      {speechBubble && (
        <div
          className={`absolute -top-6 left-1/2 -translate-x-1/2 z-30 whitespace-nowrap px-2.5 py-1 rounded-full text-[11px] font-bold shadow-md flex items-center gap-1 animate-bounce ${
            isScaredPose
              ? "bg-amber-50 text-rose-700 border-2 border-cyan-400"
              : "bg-white text-gray-900 border border-cyan-400"
          }`}
        >
          <span>{speechBubble}</span>
        </div>
      )}

      {/* Subtle floor shadow only when resting/landing */}
      {!isFlyingPose && !isTurnPressPose && (
        <div
          className={`absolute bottom-0.5 left-1/2 -translate-x-1/2 rounded-full transition-all duration-300 ${
            isSleepPose
              ? "w-[80%] h-4 blur-md bg-slate-900/25"
              : isScaredPose
              ? "w-[74%] h-3.5 blur-md bg-cyan-500/35"
              : "w-[64%] h-2.5 blur-sm bg-slate-900/15"
          }`}
        />
      )}

      {/* 1. Resting Standing Pose */}
      <img
        src={dineIdleImg}
        alt="Dine Robot"
        referrerPolicy="no-referrer"
        draggable={false}
        className={`w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
          isStandingPose ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* 2. Standing Greeting / Waving Hi Pose */}
      <img
        src={dineWaveImg}
        alt="Dine Robot waving Hi"
        referrerPolicy="no-referrer"
        draggable={false}
        className={`absolute inset-0 w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
          isWavePose ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* 3. 3D Sleeping Pose when Listening is Off */}
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-200 ${
          isSleepPose ? "opacity-100" : "opacity-0"
        }`}
      >
        <div
          className={`w-full h-full ${
            isSleepPose ? "animate-robot-sleep-3d" : ""
          }`}
        >
          <img
            src={dineSleepImg}
            alt="Dine Robot sleeping (Listening Off)"
            referrerPolicy="no-referrer"
            draggable={false}
            className="w-full h-full object-contain drop-shadow-[0_14px_14px_rgba(15,23,42,0.22)]"
          />
        </div>

        {isSleepPose && (
          <div className="absolute -top-2 right-1 pointer-events-none select-none">
            <span
              className="block text-xs font-extrabold text-cyan-500 drop-shadow-[0_0_6px_rgba(56,189,248,0.75)] animate-robot-zzz-float"
              style={{ animationDelay: "0s" }}
            >
              Z
            </span>
            <span
              className="block text-[10px] font-bold text-sky-400 drop-shadow-[0_0_5px_rgba(56,189,248,0.7)] animate-robot-zzz-float ml-2 -mt-1"
              style={{ animationDelay: "0.9s" }}
            >
              z
            </span>
            <span
              className="block text-[9px] font-bold text-cyan-300 drop-shadow-[0_0_4px_rgba(56,189,248,0.65)] animate-robot-zzz-float -ml-1 -mt-1"
              style={{ animationDelay: "1.8s" }}
            >
              z
            </span>
          </div>
        )}
      </div>

      {/* 3B. Scared / Startled 3D Wake-Up Reaction Pose */}
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-100 ${
          isScaredPose ? "opacity-100" : "opacity-0"
        }`}
      >
        {isScaredPose && (
          <>
            <div className="absolute inset-x-2 bottom-2 h-24 rounded-full border-4 border-cyan-400/80 animate-robot-shockwave-3d" />
            <div
              className="absolute inset-x-4 bottom-2 h-24 rounded-full border-2 border-amber-400/80 animate-robot-shockwave-3d"
              style={{ animationDelay: "0.14s" }}
            />
          </>
        )}
        <div
          className={`w-full h-full ${
            isScaredPose ? "animate-robot-startle-3d" : ""
          }`}
        >
          <img
            src={dineScaredImg}
            alt="Dine Robot startled awake"
            referrerPolicy="no-referrer"
            draggable={false}
            className="w-full h-full object-contain drop-shadow-[0_18px_20px_rgba(6,182,212,0.45)]"
          />
        </div>
      </div>

      {/* 4. Flying Up & Returning Jet-Boot Pose */}
      <img
        src="/assets/aistudio/image_ccb7504e.png"
        alt="Dine Robot flying with rocket boots"
        referrerPolicy="no-referrer"
        draggable={false}
        className={`absolute inset-0 w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
          isFlyingPose ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* 5. Turned Side/Pressing Button Pose */}
      <img
        src="/assets/aistudio/image_b02ad329.png"
        alt="Dine Robot turning to press button"
        referrerPolicy="no-referrer"
        draggable={false}
        className={`absolute inset-0 w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
          isTurnPressPose ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Live Facial Blinking (upright poses), Wave Accents, & Fingertip Press Ripple */}
      <svg
        viewBox="0 0 300 400"
        className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
      >
        <defs>
          <filter id="cyanGlow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Smooth blinking eyelids on upright standing/waving poses */}
        {isBlinking && (isStandingPose || isWavePose) && (
          <g>
            <circle cx="115" cy="116" r="24" fill="#0d3559" />
            <path
              d="M 94 118 Q 115 129 136 118"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              strokeLinecap="round"
              filter="url(#cyanGlow)"
            />
            <circle cx="185" cy="116" r="24" fill="#0d3559" />
            <path
              d="M 164 118 Q 185 129 206 118"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              strokeLinecap="round"
              filter="url(#cyanGlow)"
            />
          </g>
        )}

        {/* Subtle wave lines when greeting "Hi!" */}
        {isWavePose && isWaving && (
          <g className="animate-pulse">
            <path
              d="M 20 148 Q 14 160 22 172"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.5"
              strokeLinecap="round"
              filter="url(#cyanGlow)"
            />
            <path
              d="M 65 138 Q 73 148 67 160"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.5"
              strokeLinecap="round"
              filter="url(#cyanGlow)"
            />
          </g>
        )}

        {/* Electric shock sparks around startled robot */}
        {isScaredPose && (
          <g className="animate-pulse">
            <polyline
              points="18,128 32,118 24,110 42,102"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#cyanGlow)"
            />
            <polyline
              points="282,128 268,118 276,110 258,102"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#cyanGlow)"
            />
            <polyline
              points="150,18 144,34 156,34 148,50"
              fill="none"
              stroke="#facc15"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#cyanGlow)"
            />
          </g>
        )}

        {/* Glowing tap spark right at raised fingertips of turned pressing image (x=248, y=155) */}
        {isTurnPressPose && (
          <g>
            <circle
              cx="248"
              cy="155"
              r="7"
              fill="#38bdf8"
              opacity="0.75"
              filter="url(#cyanGlow)"
            />
            <circle
              cx="248"
              cy="155"
              r="14"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              className="animate-robot-tap-ripple"
              style={{ transformOrigin: "248px 155px" }}
            />
            <circle
              cx="248"
              cy="155"
              r="21"
              fill="none"
              stroke="#ff4b4b"
              strokeWidth="2.2"
              className="animate-robot-tap-ripple"
              style={{ transformOrigin: "248px 155px", animationDelay: "0.14s" }}
            />
          </g>
        )}
      </svg>
    </div>
  );
};
