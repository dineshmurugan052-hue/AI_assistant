import re
import json
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException, UploadFile, File
from pydantic import BaseModel
from google.genai import types
from database import (
    init_db,
    get_connection,
    get_batches,
    add_batch,
    update_batch,
    add_student,
    delete_student,
    get_daily_attendance_grid,
    save_today_attendance,
    get_weekly_projects_grid,
    save_weekly_projects,
    get_attendance_report,
    get_project_report,
)
from rag_engine import ask_strict_rag_if_matched, call_gemini, _client, GEMINI_MODEL

app = FastAPI(title="Batch & Student Attendance Copilot API")


@app.on_event("startup")
def on_startup():
    init_db()


class BatchCreate(BaseModel):
    batch_name: str
    timing: str


class BatchUpdate(BaseModel):
    batch_name: str
    timing: str


class StudentCreate(BaseModel):
    student_code: str
    student_name: str
    batch_id: int


class AttendanceBatchUpdate(BaseModel):
    updates: list[dict]


class ProjectBatchUpdate(BaseModel):
    updates: list[dict]


class ChatRequest(BaseModel):
    batch_id: int
    question: str
    history: list[dict] = []


@app.post("/transcribe")
async def transcribe_audio(file: UploadFile = File(...)):
    try:
        audio_bytes = await file.read()
        mime_type = file.content_type or "audio/wav"
        prompt = (
            "Transcribe this spoken command accurately into text. "
            "The speaker may speak in English or Tanglish (Tamil words written in English letters like 'batch 1 la Ram add pannu', 'open project page'). "
            "Return ONLY the transcribed text, nothing else."
        )
        response = _client.models.generate_content(
            model=GEMINI_MODEL,
            contents=[
                prompt,
                types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
            ],
            config=types.GenerateContentConfig(temperature=0.0),
        )
        transcript = (response.text or "").strip()
        return {"text": transcript}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Audio transcription error: {exc}")


@app.get("/batches")
def list_batches():
    return get_batches()


@app.post("/batches")
def create_batch(payload: BatchCreate):
    new_id = add_batch(payload.batch_name, payload.timing)
    return {"status": "ok", "batch_id": new_id}


@app.put("/batches/{batch_id}")
def edit_batch(batch_id: int, payload: BatchUpdate):
    update_batch(batch_id, payload.batch_name, payload.timing)
    return {"status": "ok"}


@app.post("/students")
def create_student(payload: StudentCreate):
    add_student(payload.student_code, payload.student_name, payload.batch_id)
    return {"status": "ok"}


@app.delete("/students/{student_code}")
def remove_student(student_code: str):
    delete_student(student_code)
    return {"status": "ok"}


@app.get("/attendance/{batch_id}")
def read_attendance(batch_id: int):
    return get_daily_attendance_grid(batch_id)


@app.post("/attendance/{batch_id}")
def write_today_attendance(batch_id: int, payload: AttendanceBatchUpdate):
    save_today_attendance(batch_id, payload.updates)
    return {"status": "ok"}


@app.get("/projects/{batch_id}")
def read_projects(batch_id: int):
    return get_weekly_projects_grid(batch_id)


@app.post("/projects/{batch_id}")
def write_projects(batch_id: int, payload: ProjectBatchUpdate):
    save_weekly_projects(batch_id, payload.updates)
    return {"status": "ok"}


@app.get("/reports/attendance/{batch_id}")
def attendance_report(batch_id: int):
    return get_attendance_report(batch_id)


@app.get("/reports/projects/{batch_id}")
def project_report(batch_id: int):
    return get_project_report(batch_id)


def _clean_json_response(raw_text: str) -> dict:
    cleaned = re.sub(r"```json|```", "", raw_text or "").strip()
    return json.loads(cleaned)


def _generate_next_student_code(offset: int = 0) -> str:
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT student_code FROM students")
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    max_num = 0
    for (code,) in rows:
        match = re.search(r"(\d+)$", code or "")
        if match:
            max_num = max(max_num, int(match.group(1)))
    return f"stu{max_num + 1 + offset}"


def _resolve_target_batch_id(default_batch_id: int, query_text: str, batches_list: list[dict]) -> int:
    q_lower = query_text.lower()
    m = re.search(r"batch\s*(\d+)", q_lower)
    if m:
        b_num = int(m.group(1))
        found = next((b["batch_id"] for b in batches_list if b["batch_id"] == b_num or f"batch {b_num}" in b["batch_name"].lower()), None)
        if found:
            return found
    for b in batches_list:
        if b["batch_name"].lower() in q_lower:
            return b["batch_id"]
    return default_batch_id


def _get_batch_students(batch_id: int) -> list[dict]:
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        "SELECT student_code, student_name, batch_id FROM students WHERE batch_id = %s AND status = 'Active'",
        (batch_id,),
    )
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    return rows


def _get_datewise_attendance_logs(batch_id: int) -> dict[str, list[str]]:
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT student_code, att_date, att_status
        FROM attendance
        WHERE batch_id = %s
        ORDER BY att_date ASC
        """,
        (batch_id,),
    )
    rows = cursor.fetchall()
    cursor.close()
    conn.close()

    logs: dict[str, list[str]] = {}
    for r in rows:
        logs.setdefault(r["student_code"], []).append(f"{r['att_date']}: {r['att_status']}")
    return logs


def _match_students_in_list(students: list[dict], text: str) -> tuple[list[dict], str | None]:
    q_lower = text.lower()
    q_tokens = [w for w in re.findall(r"[a-z0-9]+", q_lower) if len(w) >= 2]

    exact_code = [s for s in students if s["student_code"].lower() in q_tokens]
    if exact_code:
        return exact_code, None

    matched_by_token: dict[str, list[dict]] = {}
    for tok in q_tokens:
        hits = []
        for s in students:
            s_name = s["student_name"].lower()
            name_parts = [p for p in re.findall(r"[a-z0-9]+", s_name) if len(p) >= 2]
            if tok in name_parts or (len(tok) >= 3 and tok in s_name):
                hits.append(s)
        if hits:
            distinct_names = {h["student_name"].lower() for h in hits}
            if len(hits) > 1 and len(distinct_names) == 1:
                choices = ", ".join([f"{h['student_name']} ({h['student_code']})" for h in hits])
                return [], f"Intha batch-la ore name-la multiple students irukkanga ({choices}). Exact Student ID solli confirm pannunga."
            for h in hits:
                matched_by_token[h["student_code"]] = h

    return list(matched_by_token.values()), None


def _find_students_strict(batch_id: int, query_text: str, history: list[dict] | None = None) -> tuple[list[dict], str | None]:
    q_lower = query_text.lower()
    batch_students = _get_batch_students(batch_id)

    if any(w in q_lower for w in ["all students", "ella students", "every student"]):
        return batch_students, None

    matched, amb_msg = _match_students_in_list(batch_students, query_text)
    if amb_msg:
        return [], amb_msg
    if matched:
        return matched, None

    pronoun_triggers = ["avanga", "rendu perum", "both", "them", "they", "he", "she", "his", "her"]
    if history and any(p in q_lower for p in pronoun_triggers):
        for msg in reversed(history[-4:]):
            prev_text = msg.get("content", "")
            prev_matched, prev_amb = _match_students_in_list(batch_students, prev_text)
            if prev_amb:
                return [], prev_amb
            if prev_matched:
                return prev_matched, None

    return [], None


def _update_student_name(student_code: str, new_name: str):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("UPDATE students SET student_name = %s WHERE student_code = %s", (new_name, student_code))
    conn.commit()
    cursor.close()
    conn.close()


def _save_attendance_for_date(batch_id: int, target_date: date, student_codes: list[str], status: str):
    conn = get_connection()
    cursor = conn.cursor()
    for code in student_codes:
        cursor.execute(
            """
            INSERT INTO attendance (student_code, batch_id, att_date, att_status)
            VALUES (%s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE att_status = VALUES(att_status)
            """,
            (code, batch_id, target_date, status),
        )
    conn.commit()
    cursor.close()
    conn.close()


def _detect_navigation(q_lower: str) -> str | None:
    nav_triggers = ["open", "go to", "goto", "show", "switch", "navigate", "page", "tab", "ponga", "kaattu"]
    if not any(t in q_lower for t in nav_triggers):
        return None
    if "attendance report" in q_lower:
        return "Attendance Report"
    if "project report" in q_lower:
        return "Project Report"
    if "project" in q_lower and ("page" in q_lower or "tab" in q_lower or "open" in q_lower or "go to" in q_lower):
        return "Projects"
    if "attendance" in q_lower:
        return "Attendance"
    if "update" in q_lower and ("page" in q_lower or "tab" in q_lower or "open" in q_lower or "go to" in q_lower):
        return "Updates"
    return None


@app.post("/chat")
def ai_assistant_chat(req: ChatRequest):
    q_raw = req.question.strip()
    q_lower = q_raw.lower()
    batches_list = get_batches()
    batch_map_str = ", ".join([f"{b['batch_id']}: {b['batch_name']} ({b['timing']})" for b in batches_list])
    effective_batch_id = _resolve_target_batch_id(req.batch_id, q_raw, batches_list)
    effective_batch_label = next(
        (f"{b['batch_name']} ({b['timing']})" for b in batches_list if b["batch_id"] == effective_batch_id),
        f"Batch {effective_batch_id}",
    )

    # 0A. Navigation / Open Page via Voice or Chat
    target_page = _detect_navigation(q_lower)
    if target_page:
        return {
            "answer": f"Opening {target_page} page.",
            "navigate_to": target_page,
        }

    # 0B. Switch Batch via Voice or Chat
    if any(k in q_lower for k in ["open batch", "switch batch", "switch to batch", "select batch", "go to batch"]):
        m = re.search(r"batch\s*(\d+)", q_lower)
        if m:
            b_num = int(m.group(1))
            found_b = next((b for b in batches_list if b["batch_id"] == b_num or f"batch {b_num}" in b["batch_name"].lower()), None)
            if found_b:
                return {
                    "answer": f"Switched to {found_b['batch_name']} ({found_b['timing']}).",
                    "switch_batch_id": found_b["batch_id"],
                }

    # 0C. Translate / Repeat previous assistant message
    if any(k in q_lower for k in ["say in english", "in english", "english la sollu", "translate to english", "repeat"]):
        last_assistant = next((m["content"] for m in reversed(req.history) if m.get("role") == "assistant"), None)
        if last_assistant:
            tr_prompt = f"""
Rewrite this exact message clearly in simple natural English without adding any new facts:
"{last_assistant}"
"""
            try:
                return {"answer": call_gemini(tr_prompt)}
            except Exception as exc:
                raise HTTPException(status_code=500, detail=f"Translate error: {exc}")

    # A1. Explicit Batch Create ONLY when user asks to create/add a batch
    is_explicit_batch_create = (
        ("new batch" in q_lower)
        or bool(re.search(r"\b(add|create)\s+(a\s+)?batch\b", q_lower))
        or ("batch" in q_lower and ("timing" in q_lower or "time" in q_lower) and "add" in q_lower)
    ) and ("student" not in q_lower) and ("attendace" not in q_lower) and ("attendance" not in q_lower)

    if is_explicit_batch_create:
        b_prompt = f"""
Extract new batch name and timing from: "{q_raw}"
Return ONLY JSON: {{"batch_name": "Batch 4", "timing": "5:00 PM"}}
If missing timing, use "TBD".
"""
        try:
            parsed = _clean_json_response(call_gemini(b_prompt))
            b_name = (parsed.get("batch_name") or "").strip()
            b_time = (parsed.get("timing") or "TBD").strip()
            if b_name:
                new_id = add_batch(b_name, b_time)
                return {"answer": f"Created {b_name} ({b_time}, ID: {new_id}) in MySQL.", "navigate_to": "Updates"}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Create batch error: {exc}")

    # A2. Student Add via Chat
    is_student_add = any(k in q_lower for k in ["add", "create", "ser", "add pan", "add panu", "add pananum"]) and not any(
        k in q_lower for k in ["timing", "time", "rename", "edit", "delete", "remove"]
    )

    if is_student_add:
        extract_prompt = f"""
The user wants to ADD one or more students to a batch.
Available batches: {batch_map_str}
Default batch_id if not specified: {req.batch_id}

Extract ONLY the person name(s) being added as students (ignore words like "batch", "student", "attendance", "attendace", "add", "la", "ni", "nu", "oru", "pannu", "pananum").
Return ONLY valid JSON: {{"student_names": ["Raji", "Tammim"], "batch_id": 1}}

Request: {q_raw}
"""
        try:
            parsed = _clean_json_response(call_gemini(extract_prompt))
            names_raw = parsed.get("student_names") or []
            if isinstance(names_raw, str):
                names_raw = [names_raw]
            clean_names = [n.strip() for n in names_raw if isinstance(n, str) and n.strip()]
            target_batch_id = int(parsed.get("batch_id") or effective_batch_id)
            if clean_names:
                added_list = []
                for idx, s_nm in enumerate(clean_names):
                    new_code = _generate_next_student_code(offset=idx)
                    add_student(new_code, s_nm, target_batch_id)
                    added_list.append(f"{s_nm} ({new_code})")
                b_label = next(
                    (f"{b['batch_name']} ({b['timing']})" for b in batches_list if b["batch_id"] == target_batch_id),
                    f"Batch {target_batch_id}",
                )
                return {
                    "answer": f"Added {', '.join(added_list)} to {b_label} in MySQL.",
                    "switch_batch_id": target_batch_id,
                }
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Add student error: {exc}")

    # A3. Batch Edit via Chat
    if "batch" in q_lower and any(k in q_lower for k in ["timing", "time", "rename", "edit", "maathu", "change"]):
        e_prompt = f"""
Given batches: {batch_map_str}
Current selected batch_id: {effective_batch_id}
Extract which batch_id to edit, new batch_name (if renaming, else null), and new timing (if changing time, else null).
Request: "{q_raw}"
Return ONLY JSON: {{"batch_id": 1, "batch_name": null, "timing": "11:00 AM"}}
"""
        try:
            parsed = _clean_json_response(call_gemini(e_prompt))
            target_b_id = int(parsed.get("batch_id") or effective_batch_id)
            current_b = next((b for b in batches_list if b["batch_id"] == target_b_id), None)
            if current_b:
                new_b_name = (parsed.get("batch_name") or current_b["batch_name"]).strip()
                new_b_time = (parsed.get("timing") or current_b["timing"]).strip()
                update_batch(target_b_id, new_b_name, new_b_time)
                return {"answer": f"Updated {new_b_name} ({new_b_time}) in MySQL."}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Edit batch error: {exc}")

    # B. Student Delete / Rename via Chat (Works with "delete raji" or "delete student raji")
    if any(k in q_lower for k in ["delete", "remove", "del", "thookku", "neekku"]):
        matched, amb_msg = _find_students_strict(effective_batch_id, q_raw, req.history)
        if amb_msg:
            return {"answer": amb_msg}
        if matched:
            deleted_names = []
            for st in matched:
                delete_student(st["student_code"])
                deleted_names.append(f"{st['student_name']} ({st['student_code']})")
            return {"answer": f"Deleted student from {effective_batch_label}: {', '.join(deleted_names)}."}
        return {"answer": f"Intha student {effective_batch_label}-la illai."}

    if "name" in q_lower and any(k in q_lower for k in ["change", "update", "edit", "maathu", "rename"]):
        matched, amb_msg = _find_students_strict(effective_batch_id, q_raw, req.history)
        if amb_msg:
            return {"answer": amb_msg}
        if matched:
            n_prompt = f"""
Current student name: "{matched[0]['student_name']}"
Extract the new name from request: "{q_raw}"
Return ONLY JSON: {{"new_name": "Updated Name"}}
"""
            try:
                parsed = _clean_json_response(call_gemini(n_prompt))
                new_nm = (parsed.get("new_name") or "").strip()
                if new_nm:
                    _update_student_name(matched[0]["student_code"], new_nm)
                    return {"answer": f"Updated student {matched[0]['student_code']} in {effective_batch_label} name to {new_nm}."}
            except Exception as exc:
                raise HTTPException(status_code=500, detail=f"Rename student error: {exc}")

    # C. Update Weekly Projects or Attendance via Chat (Strict Batch Only)
    is_project_action = ("project" in q_lower or "week" in q_lower) and any(
        k in q_lower for k in ["update", "mark", "change", "set", "maathu", "pannu", "pannittan", "completed", "complete", "comple", "progress", "pending", "two", "2", "three", "3", "all"]
    )
    is_attendance_action = any(
        k in q_lower for k in ["present", "persent", "online", "absent", "absnt", "abset", "attend", "podu"]
    ) and not any(
        k in q_lower for k in ["when", "date", "why", "ethana", "how many", "who", "yaaru", "percentage", "percent", "report", "show"]
    )

    if is_project_action:
        targets, amb_msg = _find_students_strict(effective_batch_id, q_raw, req.history)
        if amb_msg:
            return {"answer": amb_msg}
        if not targets:
            return {"answer": f"Student {effective_batch_label}-la kidaikkala. Batch name/ID or Student ID specify pannunga."}
        proj_extract_prompt = f"""
Determine which weekly projects should be updated based on this message: "{q_raw}"
Valid week keys:
- "Week 1 (SQL Opt.)"
- "Week 2 (RAG Pipeline)"
- "Week 3 (Gemini App)"
Valid status values: "Completed", "In Progress", "Not Started".

Rules:
- "two project" / "2 projects" completed -> mark "Week 1 (SQL Opt.)" and "Week 2 (RAG Pipeline)" as "Completed".
- "three project" / "all projects" completed -> mark all 3 as "Completed".
- Specific week mentioned (e.g., "week 2 mattum complete", "3rd week") -> update that week with requested status.

Return ONLY valid JSON:
{{"Week 1 (SQL Opt.)": "Completed"}}
"""
        try:
            week_updates = _clean_json_response(call_gemini(proj_extract_prompt))
            if isinstance(week_updates, dict) and week_updates:
                payload_list = []
                for st in targets:
                    item = {"student_code": st["student_code"]}
                    item.update(week_updates)
                    payload_list.append(item)
                save_weekly_projects(effective_batch_id, payload_list)
                names_str = ", ".join([f"{s['student_name']} ({s['student_code']})" for s in targets])
                summary = ", ".join([f"{k}: {v}" for k, v in week_updates.items()])
                return {"answer": f"Updated projects in {effective_batch_label} for {names_str} -> {summary}."}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Project update error: {exc}")

    if is_attendance_action:
        targets, amb_msg = _find_students_strict(effective_batch_id, q_raw, req.history)
        if amb_msg:
            return {"answer": amb_msg}
        if not targets:
            return {"answer": f"Student {effective_batch_label}-la kidaikkala. Batch name/ID or Student ID specify pannunga."}

        att_status = "Present"
        if "online" in q_lower:
            att_status = "Online"
        elif any(w in q_lower for w in ["absent", "absnt", "abset", "leave"]):
            att_status = "Absent"

        if "yesterday" in q_lower:
            target_dt = date.today() - timedelta(days=1)
        elif any(w in q_lower for w in ["tomorrow", "tomorry", "tommorow", "tomorow"]):
            target_dt = date.today() + timedelta(days=1)
        else:
            target_dt = date.today()

        codes = [s["student_code"] for s in targets]
        _save_attendance_for_date(effective_batch_id, target_dt, codes, att_status)
        names_str = ", ".join([f"{s['student_name']} ({s['student_code']})" for s in targets])
        return {"answer": f"Updated attendance in {effective_batch_label} for {names_str} on {target_dt} to {att_status} in MySQL."}

    # D. Strict RAG for Course / Project Guidelines
    guideline_keywords = ["rule", "policy", "guideline", "minimum", "deadline", "friday", "camera", "mic", "locked"]
    if any(k in q_lower for k in guideline_keywords):
        rag_answer = ask_strict_rag_if_matched(q_raw)
        if rag_answer:
            return {"answer": rag_answer}

    # E. Read MySQL Attendance & Project Records (Strict Batch Only)
    att_rows = get_attendance_report(effective_batch_id)
    proj_rows = get_project_report(effective_batch_id)
    daily_data = get_daily_attendance_grid(effective_batch_id)
    date_logs = _get_datewise_attendance_logs(effective_batch_id)

    query_tokens = [w for w in re.findall(r"[a-z0-9]+", q_lower) if len(w) >= 3]
    matched_student = any(
        any(tok in r["student_name"].lower() or tok in r["student_code"].lower() for tok in query_tokens)
        for r in att_rows
    )

    db_keywords = [
        "present", "persent", "absent", "absnt", "abset", "leave", "online", "attendance", "attendence",
        "project", "week", "mudich", "mudikkala", "pending", "completed", "comple",
        "batch", "student", "percent", "percentage", "today", "yesterday", "tomorrow",
        "when", "date", "why", "status", "report", "list", "yaaru", "ethana", "he", "she", "avanga"
    ]

    if not (matched_student or any(k in q_lower for k in db_keywords)):
        return {
            "answer": "Sorry, naan Batch Attendance, Student Project records, and Course Guidelines pathi mattum dhaan answer pannuven."
        }

    today_rows = daily_data.get("rows", [])
    present_today = [f"{r['student_name']} ({r['student_code']})" for r in today_rows if r["today_status"] == "Present"]
    online_today = [f"{r['student_name']} ({r['student_code']})" for r in today_rows if r["today_status"] == "Online"]
    absent_today = [f"{r['student_name']} ({r['student_code']})" for r in today_rows if r["today_status"] == "Absent"]

    facts_text = f"Batch: {effective_batch_label}\n"
    facts_text += f"Today ({daily_data['today_date']}) Present: {', '.join(present_today) if present_today else 'None'}\n"
    facts_text += f"Today ({daily_data['today_date']}) Online: {', '.join(online_today) if online_today else 'None'}\n"
    facts_text += f"Today ({daily_data['today_date']}) Absent: {', '.join(absent_today) if absent_today else 'None'}\n\n"
    facts_text += "Attendance Summary & Exact Date-Wise Records:\n"
    for r in att_rows:
        code = r["student_code"]
        history_str = ", ".join(date_logs.get(code, [])) or "No dated entries"
        facts_text += (
            f"- {r['student_name']} ({code}): Present={r['present_count']}, "
            f"Online={r['online_count']}, Absent={r['absent_count']}, Total={r['total_days']}, "
            f"Attendance%={r['attendance_pct']}% | Dates: [{history_str}]\n"
        )

    facts_text += "\nWeekly Project Records:\n"
    for p in proj_rows:
        facts_text += (
            f"- {p['student_name']} ({p['student_code']}): Week1={p['Week 1']}, "
            f"Week2={p['Week 2']}, Week3={p['Week 3']}, Completed={p['completed_count']} ({p['completion_pct']}%)\n"
        )

    recent_chat = ""
    if req.history:
        recent_items = req.history[-4:]
        recent_chat = "\nRecent Conversation Context:\n" + "\n".join(
            f"{m.get('role', 'user')}: {m.get('content', '')}" for m in recent_items
        )

    prompt = f"""
You are a strict Batch & Student Attendance Assistant.
Answer ONLY using the MySQL facts below for {effective_batch_label}. Do NOT use outside knowledge, Google Search, or assumptions.
Keep the response clear, concise, and natural to read aloud. Do not use markdown asterisks.
When a student is marked Absent, you may naturally refer to it as "leave pottaru" / Absent.
Use Recent Conversation Context only to resolve pronouns like "he", "she", "his", or "avanga".
If the user asks for exact absent/present/online dates, check the "Dates: [...]" list for that student.
If a student or detail is not in the facts below, say: "Intha record database-la illai."

{facts_text}
{recent_chat}

Question: {q_raw}
"""
    try:
        answer = call_gemini(prompt)
        return {"answer": answer}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gemini LLM error: {exc}")