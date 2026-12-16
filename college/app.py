import io
import re
import hashlib
import requests
import pandas as pd
import streamlit as st
from gtts import gTTS

API_URL = "http://localhost:8000"

st.set_page_config(page_title="Batch & Student Attendance Copilot", layout="wide")

st.markdown(
    """
    <style>
        .block-container {padding-top: 1.2rem; padding-bottom: 1.2rem;}
        .stButton > button {width: 100%; text-align: left; border-radius: 8px; padding: 0.5rem 0.8rem;}
    </style>
    """,
    unsafe_allow_html=True,
)

if "active_page" not in st.session_state:
    st.session_state.active_page = "Attendance"
if "chat_history" not in st.session_state:
    st.session_state.chat_history = []
if "last_audio_hash" not in st.session_state:
    st.session_state.last_audio_hash = None
if "latest_tts_audio" not in st.session_state:
    st.session_state.latest_tts_audio = None
if "pending_batch_label" not in st.session_state:
    st.session_state.pending_batch_label = None


def text_to_speech_bytes(text: str) -> bytes | None:
    clean_text = re.sub(r"[*#`]", "", text).strip()
    if not clean_text:
        return None
    try:
        tts = gTTS(text=clean_text, lang="en", tld="co.in", slow=False)
        fp = io.BytesIO()
        tts.write_to_fp(fp)
        fp.seek(0)
        return fp.read()
    except Exception:
        return None


def send_chat_command(batch_id: int, question_text: str, voice_enabled: bool, batch_options_map: dict):
    recent_history = st.session_state.chat_history[-4:]
    st.session_state.chat_history.append({"role": "user", "content": question_text})
    navigate_target = None
    switch_batch_id = None

    try:
        resp = requests.post(
            f"{API_URL}/chat",
            json={
                "batch_id": batch_id,
                "question": question_text,
                "history": recent_history,
            },
            timeout=60,
        )
        resp.raise_for_status()
        data = resp.json()
        reply = data.get("answer", "")
        navigate_target = data.get("navigate_to")
        switch_batch_id = data.get("switch_batch_id")
    except Exception as e:
        reply = f"Error connecting to backend/LLM: {e}"

    st.session_state.chat_history.append({"role": "assistant", "content": reply})

    if voice_enabled:
        st.session_state.latest_tts_audio = text_to_speech_bytes(reply)
    else:
        st.session_state.latest_tts_audio = None

    if navigate_target:
        st.session_state.active_page = navigate_target

    if switch_batch_id:
        for lbl, bid in batch_options_map.items():
            if bid == switch_batch_id:
                st.session_state.pending_batch_label = lbl
                break


def fetch_batches():
    try:
        r = requests.get(f"{API_URL}/batches", timeout=10)
        r.raise_for_status()
        return r.json()
    except Exception:
        return [
            {"batch_id": 1, "batch_name": "Batch 1", "timing": "10:30 AM"},
            {"batch_id": 2, "batch_name": "Batch 2", "timing": "12:00 PM"},
            {"batch_id": 3, "batch_name": "Batch 3", "timing": "3:00 PM"},
        ]


batches = fetch_batches()
batch_options = {f"{b['batch_name']} ({b['timing']})": b["batch_id"] for b in batches}

# Apply pending batch switch BEFORE instantiating the selectbox widget
if st.session_state.pending_batch_label in batch_options:
    st.session_state["batch_selector"] = st.session_state.pending_batch_label
    st.session_state.pending_batch_label = None

with st.sidebar:
    st.markdown("### Batch & Student Control")
    nav_items = ["Attendance", "Projects", "Updates", "Attendance Report", "Project Report"]
    for item in nav_items:
        btn_type = "primary" if st.session_state.active_page == item else "secondary"
        if st.button(item, key=f"nav_{item}", type=btn_type):
            st.session_state.active_page = item
            st.rerun()

st.markdown("## Batch & Student Attendance Copilot")
selected_batch_label = st.selectbox("Select Batch:", list(batch_options.keys()), key="batch_selector")
selected_batch_id = batch_options[selected_batch_label]

center_col, ai_col = st.columns([2.2, 1.0], gap="large")

with center_col:
    page = st.session_state.active_page

    if page == "Attendance":
        st.markdown(f"#### {selected_batch_label} Students (Daily Attendance)")
        data = requests.get(f"{API_URL}/attendance/{selected_batch_id}", timeout=10).json()
        y_date = data["yesterday_date"]
        t_date = data["today_date"]
        df = pd.DataFrame(data["rows"])

        if df.empty:
            st.info("Intha batch-la students illai. 'Updates' page-la add pannunga.")
        else:
            search_q = st.text_input("Search student...", placeholder="Name or ID").strip().lower()
            if search_q:
                df = df[
                    df["student_name"].str.lower().str.contains(search_q)
                    | df["student_code"].str.lower().str.contains(search_q)
                ]

            edited_df = st.data_editor(
                df,
                hide_index=True,
                use_container_width=True,
                column_config={
                    "student_code": st.column_config.TextColumn("Student ID", disabled=True),
                    "student_name": st.column_config.TextColumn("Student Name", disabled=True),
                    "yesterday_status": st.column_config.TextColumn(f"Yesterday Attendance ({y_date})", disabled=True),
                    "today_status": st.column_config.SelectboxColumn(
                        f"Today Attendance ({t_date})",
                        options=["Present", "Online", "Absent"],
                        required=True,
                    ),
                },
            )

            if st.button("Save Grid Changes", type="primary"):
                updates = [
                    {"student_code": row["student_code"], "today_status": row["today_status"]}
                    for _, row in edited_df.iterrows()
                ]
                requests.post(
                    f"{API_URL}/attendance/{selected_batch_id}",
                    json={"updates": updates},
                    timeout=10,
                )
                st.success("Today's attendance MySQL-la save aagiduchu!")
                st.rerun()

            p_cnt = (edited_df["today_status"] == "Present").sum()
            o_cnt = (edited_df["today_status"] == "Online").sum()
            a_cnt = (edited_df["today_status"] == "Absent").sum()
            st.caption(f"Total: {len(edited_df)} Students  |  Present: {p_cnt}  |  Online: {o_cnt}  |  Absent: {a_cnt}")

    elif page == "Projects":
        st.markdown(f"#### {selected_batch_label} Students (Weekly Project Tracker)")
        proj_data = requests.get(f"{API_URL}/projects/{selected_batch_id}", timeout=10).json()
        weeks = proj_data["weeks"]
        pdf = pd.DataFrame(proj_data["rows"])

        if pdf.empty:
            st.info("Intha batch-la students illai. 'Updates' page-la add pannunga.")
        else:
            search_q = st.text_input("Search student...", placeholder="Name or ID", key="proj_search").strip().lower()
            if search_q:
                pdf = pdf[
                    pdf["student_name"].str.lower().str.contains(search_q)
                    | pdf["student_code"].str.lower().str.contains(search_q)
                ]

            col_cfg = {
                "student_code": st.column_config.TextColumn("Student ID", disabled=True),
                "student_name": st.column_config.TextColumn("Student Name", disabled=True),
            }
            for wk in weeks:
                col_cfg[wk] = st.column_config.SelectboxColumn(
                    wk,
                    options=["Completed", "In Progress", "Not Started"],
                    required=True,
                )

            edited_proj = st.data_editor(
                pdf,
                hide_index=True,
                use_container_width=True,
                column_config=col_cfg,
            )

            if st.button("Save Grid Changes", type="primary", key="save_proj_btn"):
                updates = edited_proj.to_dict(orient="records")
                requests.post(
                    f"{API_URL}/projects/{selected_batch_id}",
                    json={"updates": updates},
                    timeout=10,
                )
                st.success("Weekly project status MySQL-la save aagiduchu!")
                st.rerun()

    elif page == "Updates":
        st.markdown(f"#### {selected_batch_label} (Manage Students & Batches)")
        action = st.selectbox(
            "Update Action:",
            ["Add New Student", "Add New Batch", "Edit Batch Name & Timing", "Edit Attendance"],
        )

        if action == "Add New Student":
            with st.form("add_student_form"):
                c1, c2, c3 = st.columns(3)
                s_code = c1.text_input("Student ID", placeholder="STU111")
                s_name = c2.text_input("Student Name", placeholder="Enter full name")
                target_batch = c3.selectbox(
                    "Batch",
                    list(batch_options.keys()),
                    index=list(batch_options.values()).index(selected_batch_id),
                )
                submitted = st.form_submit_button("Add Student", type="primary")
                if submitted and s_code and s_name:
                    requests.post(
                        f"{API_URL}/students",
                        json={
                            "student_code": s_code.strip(),
                            "student_name": s_name.strip(),
                            "batch_id": batch_options[target_batch],
                        },
                        timeout=10,
                    )
                    st.success(f"{s_name} ({s_code}) added!")
                    st.rerun()

        elif action == "Add New Batch":
            with st.form("add_batch_form"):
                c1, c2 = st.columns(2)
                b_name = c1.text_input("Batch Name", placeholder="Batch 4")
                b_time = c2.text_input("Timing", placeholder="4:30 PM")
                if st.form_submit_button("Save Batch", type="primary") and b_name and b_time:
                    requests.post(
                        f"{API_URL}/batches",
                        json={"batch_name": b_name.strip(), "timing": b_time.strip()},
                        timeout=10,
                    )
                    st.success(f"{b_name} ({b_time}) created!")
                    st.rerun()

        elif action == "Edit Batch Name & Timing":
            with st.form("edit_batch_form"):
                current_b = next(b for b in batches if b["batch_id"] == selected_batch_id)
                c1, c2 = st.columns(2)
                new_name = c1.text_input("Batch Name", value=current_b["batch_name"])
                new_time = c2.text_input("Timing", value=current_b["timing"])
                if st.form_submit_button("Update Batch", type="primary"):
                    requests.put(
                        f"{API_URL}/batches/{selected_batch_id}",
                        json={"batch_name": new_name.strip(), "timing": new_time.strip()},
                        timeout=10,
                    )
                    st.success("Batch updated!")
                    st.rerun()

        elif action == "Edit Attendance":
            st.info("Today's attendance-a edit panna 'Attendance' page-la dropdown maathi Save Grid Changes click pannunga.")

    elif page == "Attendance Report":
        st.markdown(f"#### {selected_batch_label} (Attendance Report & Summary)")
        rep_rows = requests.get(f"{API_URL}/reports/attendance/{selected_batch_id}", timeout=10).json()
        rdf = pd.DataFrame(rep_rows)
        if rdf.empty:
            st.info("Attendance report data illai.")
        else:
            st.dataframe(rdf, hide_index=True, use_container_width=True)
            csv_bytes = rdf.to_csv(index=False).encode("utf-8")
            st.download_button("Export CSV", data=csv_bytes, file_name="attendance_report.csv", mime="text/csv")

    elif page == "Project Report":
        st.markdown(f"#### {selected_batch_label} (Project Report & Summary)")
        prep_rows = requests.get(f"{API_URL}/reports/projects/{selected_batch_id}", timeout=10).json()
        prdf = pd.DataFrame(prep_rows)
        if prdf.empty:
            st.info("Project report data illai.")
        else:
            st.dataframe(prdf, hide_index=True, use_container_width=True)
            csv_bytes = prdf.to_csv(index=False).encode("utf-8")
            st.download_button("Export CSV", data=csv_bytes, file_name="project_report.csv", mime="text/csv")

with ai_col:
    st.markdown("#### AI Voice & Chat Assistant")
    voice_reply_on = st.toggle("Voice Response (Audio)", value=True)

    chat_box = st.container(height=360)
    with chat_box:
        for msg in st.session_state.chat_history:
            with st.chat_message(msg["role"]):
                st.write(msg["content"])

    if st.session_state.latest_tts_audio and voice_reply_on:
        st.audio(st.session_state.latest_tts_audio, format="audio/mp3", autoplay=True)

    audio_val = st.audio_input("Speak command (Mic)")
    if audio_val is not None:
        raw_bytes = audio_val.getvalue()
        audio_hash = hashlib.md5(raw_bytes).hexdigest()
        if audio_hash != st.session_state.last_audio_hash:
            st.session_state.last_audio_hash = audio_hash
            with st.spinner("Listening & processing voice..."):
                try:
                    t_resp = requests.post(
                        f"{API_URL}/transcribe",
                        files={"file": ("voice.wav", raw_bytes, audio_val.type or "audio/wav")},
                        timeout=30,
                    )
                    t_resp.raise_for_status()
                    spoken_text = t_resp.json().get("text", "").strip()
                except Exception as e:
                    spoken_text = ""
                    st.error(f"Voice error: {e}")

            if spoken_text:
                send_chat_command(selected_batch_id, spoken_text, voice_reply_on, batch_options)
                st.rerun()

    user_q = st.chat_input("Type or speak command...")
    if user_q:
        send_chat_command(selected_batch_id, user_q, voice_reply_on, batch_options)
        st.rerun()