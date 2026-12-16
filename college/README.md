# Batch & Student Attendance Copilot (Gemini 3.5 Flash-Lite + MySQL + Strict RAG)

## Setup & Run in VS Code

1. Set your `GEMINI_API_KEY` in `.env` (MySQL `root` / `Admin@123` / `college` is already configured).
2. Install dependencies:
   ```powershell
   & "C:\Users\ADMIN\AppData\Local\Programs\Python\Python314\python.exe" -m pip install -r requirements.txt
   ```
3. Start FastAPI backend (Terminal 1):
   ```powershell
   cd C:\Users\ADMIN\OneDrive\Desktop\college
   & "C:\Users\ADMIN\AppData\Local\Programs\Python\Python314\python.exe" -m uvicorn backend:app --reload --port 8000
   ```
4. Start Streamlit frontend (Terminal 2):
   ```powershell
   cd C:\Users\ADMIN\OneDrive\Desktop\college
   & "C:\Users\ADMIN\AppData\Local\Programs\Python\Python314\python.exe" -m streamlit run app.py
   ```
