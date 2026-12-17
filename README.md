# My Student Details

Full-stack React + TypeScript + Express application with daily attendance tracking, weekly project tracking, reports, course guidelines RAG, animated assistant mascot (**Dine**), voice listening & female voice replies, and Gemini AI support.

## Run Locally in VS Code (Windows PowerShell)

### 1. Prerequisites
- **Node.js v20+** (Node.js v22 LTS recommended)
- **VS Code**
- **Google Chrome or Microsoft Edge** (recommended for microphone voice listening & speech synthesis)

### 2. Extract & Open in VS Code
1. Extract the downloaded `.zip` archive into a folder (for example, `C:\Projects\attendance-copilot`).
2. Open **VS Code** -> **File > Open Folder...** -> select the extracted project folder (the folder containing `package.json`).
3. Open a PowerShell terminal in VS Code (`Ctrl + ~` or **Terminal > New Terminal**).

### 3. Configure Environment Variables (Optional for AI / Gemini Voice)
Navigation, attendance/project tables, reports, browser voice listening, and browser female voice replies work right away without an API key.  
To also enable Gemini AI chat queries, Gemini voice transcription (**Record**), and **Gemini Female** TTS:

```powershell
Copy-Item .env.example .env
```

Open `.env` in VS Code and paste your key into `GEMINI_API_KEY=...`.

### 4. Install Dependencies & Start the App
Run in VS Code PowerShell:

```powershell
npm install
npm run dev
```

> **Windows PowerShell Tip:** If PowerShell blocks `npm` with an execution policy error (`running scripts is disabled on this system`), run this once in PowerShell and retry `npm install`:
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
> ```

### 5. Open in Browser
Open **http://localhost:3000** in Chrome or Edge (`http://localhost:3000` is a secure context, so microphone listening works cleanly).

## Production Build & Start (PowerShell)

```powershell
npm run build
$env:NODE_ENV="production"
npm start
```

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts Express + Vite dev server on port `3000` |
| `npm run build` | Builds the React frontend into `dist/` |
| `npm start` | Starts the server with `node server.ts` |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`) |
