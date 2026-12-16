import os
from datetime import date, timedelta
import mysql.connector
from dotenv import load_dotenv

load_dotenv()


def get_connection():
    return mysql.connector.connect(
        host=os.getenv("MYSQL_HOST", "localhost"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", "Admin@123"),
        database=os.getenv("MYSQL_DATABASE", "college").strip(),
    )


def init_db():
    conn = mysql.connector.connect(
        host=os.getenv("MYSQL_HOST", "localhost"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", "Admin@123"),
    )
    cursor = conn.cursor()
    db_name = os.getenv("MYSQL_DATABASE", "college").strip()
    cursor.execute(f"CREATE DATABASE IF NOT EXISTS {db_name}")
    conn.commit()
    cursor.close()
    conn.close()

    conn = get_connection()
    cursor = conn.cursor()

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS batches (
            batch_id INT AUTO_INCREMENT PRIMARY KEY,
            batch_name VARCHAR(100) NOT NULL,
            timing VARCHAR(50) NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS students (
            student_code VARCHAR(30) PRIMARY KEY,
            student_name VARCHAR(120) NOT NULL,
            batch_id INT NOT NULL,
            status VARCHAR(20) DEFAULT 'Active',
            FOREIGN KEY (batch_id) REFERENCES batches(batch_id) ON DELETE CASCADE
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS attendance (
            id INT AUTO_INCREMENT PRIMARY KEY,
            student_code VARCHAR(30) NOT NULL,
            batch_id INT NOT NULL,
            att_date DATE NOT NULL,
            att_status ENUM('Present', 'Online', 'Absent') NOT NULL,
            UNIQUE KEY uq_student_date (student_code, att_date),
            FOREIGN KEY (student_code) REFERENCES students(student_code) ON DELETE CASCADE
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS weekly_projects (
            id INT AUTO_INCREMENT PRIMARY KEY,
            student_code VARCHAR(30) NOT NULL,
            batch_id INT NOT NULL,
            week_label VARCHAR(60) NOT NULL,
            proj_status ENUM('Completed', 'In Progress', 'Not Started') DEFAULT 'Not Started',
            UNIQUE KEY uq_student_week (student_code, week_label),
            FOREIGN KEY (student_code) REFERENCES students(student_code) ON DELETE CASCADE
        )
    """)

    cursor.execute("SELECT COUNT(*) FROM batches")
    if cursor.fetchone()[0] == 0:
        default_batches = [
            ("Batch 1", "10:30 AM"),
            ("Batch 2", "12:00 PM"),
            ("Batch 3", "3:00 PM"),
        ]
        cursor.executemany("INSERT INTO batches (batch_name, timing) VALUES (%s, %s)", default_batches)

    conn.commit()
    cursor.close()
    conn.close()


def get_batches():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute("SELECT * FROM batches ORDER BY batch_id ASC")
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    return rows


def add_batch(batch_name: str, timing: str):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("INSERT INTO batches (batch_name, timing) VALUES (%s, %s)", (batch_name, timing))
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return new_id


def update_batch(batch_id: int, batch_name: str, timing: str):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(
        "UPDATE batches SET batch_name = %s, timing = %s WHERE batch_id = %s",
        (batch_name, timing, batch_id),
    )
    conn.commit()
    cursor.close()
    conn.close()


def add_student(student_code: str, student_name: str, batch_id: int):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(
        """
        INSERT INTO students (student_code, student_name, batch_id, status)
        VALUES (%s, %s, %s, 'Active')
        ON DUPLICATE KEY UPDATE student_name = VALUES(student_name), batch_id = VALUES(batch_id), status = 'Active'
        """,
        (student_code, student_name, batch_id),
    )
    today = date.today()
    yesterday = today - timedelta(days=1)
    for d, st in [(yesterday, "Present"), (today, "Present")]:
        cursor.execute(
            """
            INSERT IGNORE INTO attendance (student_code, batch_id, att_date, att_status)
            VALUES (%s, %s, %s, %s)
            """,
            (student_code, batch_id, d, st),
        )
    for wk in ["Week 1 (SQL Opt.)", "Week 2 (RAG Pipeline)", "Week 3 (Gemini App)"]:
        cursor.execute(
            """
            INSERT IGNORE INTO weekly_projects (student_code, batch_id, week_label, proj_status)
            VALUES (%s, %s, %s, 'Not Started')
            """,
            (student_code, batch_id, wk),
        )
    conn.commit()
    cursor.close()
    conn.close()


def delete_student(student_code: str):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM students WHERE student_code = %s", (student_code,))
    conn.commit()
    cursor.close()
    conn.close()


def get_daily_attendance_grid(batch_id: int):
    today = date.today()
    yesterday = today - timedelta(days=1)

    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT
            s.student_code,
            s.student_name,
            COALESCE(y.att_status, 'Present') AS yesterday_status,
            COALESCE(t.att_status, 'Present') AS today_status
        FROM students s
        LEFT JOIN attendance y
            ON s.student_code = y.student_code AND y.att_date = %s
        LEFT JOIN attendance t
            ON s.student_code = t.student_code AND t.att_date = %s
        WHERE s.batch_id = %s AND s.status = 'Active'
        ORDER BY s.student_code ASC
        """,
        (yesterday, today, batch_id),
    )
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    return {"yesterday_date": str(yesterday), "today_date": str(today), "rows": rows}


def save_today_attendance(batch_id: int, updates: list[dict]):
    today = date.today()
    conn = get_connection()
    cursor = conn.cursor()
    for item in updates:
        cursor.execute(
            """
            INSERT INTO attendance (student_code, batch_id, att_date, att_status)
            VALUES (%s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE att_status = VALUES(att_status)
            """,
            (item["student_code"], batch_id, today, item["today_status"]),
        )
    conn.commit()
    cursor.close()
    conn.close()


def get_weekly_projects_grid(batch_id: int):
    weeks = ["Week 1 (SQL Opt.)", "Week 2 (RAG Pipeline)", "Week 3 (Gemini App)"]
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT student_code, student_name
        FROM students
        WHERE batch_id = %s AND status = 'Active'
        ORDER BY student_code ASC
        """,
        (batch_id,),
    )
    students = cursor.fetchall()

    cursor.execute(
        """
        SELECT student_code, week_label, proj_status
        FROM weekly_projects
        WHERE batch_id = %s
        """,
        (batch_id,),
    )
    proj_rows = cursor.fetchall()
    cursor.close()
    conn.close()

    status_map = {(r["student_code"], r["week_label"]): r["proj_status"] for r in proj_rows}
    result = []
    for st in students:
        code = st["student_code"]
        row_obj = {
            "student_code": code,
            "student_name": st["student_name"],
        }
        for wk in weeks:
            row_obj[wk] = status_map.get((code, wk), "Not Started")
        result.append(row_obj)
    return {"weeks": weeks, "rows": result}


def save_weekly_projects(batch_id: int, updates: list[dict]):
    weeks = ["Week 1 (SQL Opt.)", "Week 2 (RAG Pipeline)", "Week 3 (Gemini App)"]
    conn = get_connection()
    cursor = conn.cursor()
    for item in updates:
        code = item["student_code"]
        for wk in weeks:
            if wk in item:
                cursor.execute(
                    """
                    INSERT INTO weekly_projects (student_code, batch_id, week_label, proj_status)
                    VALUES (%s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE proj_status = VALUES(proj_status)
                    """,
                    (code, batch_id, wk, item[wk]),
                )
    conn.commit()
    cursor.close()
    conn.close()


def get_attendance_report(batch_id: int):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT
            s.student_code,
            s.student_name,
            COUNT(a.id) AS total_days,
            SUM(CASE WHEN a.att_status = 'Present' THEN 1 ELSE 0 END) AS present_count,
            SUM(CASE WHEN a.att_status = 'Online' THEN 1 ELSE 0 END) AS online_count,
            SUM(CASE WHEN a.att_status = 'Absent' THEN 1 ELSE 0 END) AS absent_count
        FROM students s
        LEFT JOIN attendance a ON s.student_code = a.student_code
        WHERE s.batch_id = %s AND s.status = 'Active'
        GROUP BY s.student_code, s.student_name
        ORDER BY s.student_code ASC
        """,
        (batch_id,),
    )
    rows = cursor.fetchall()
    cursor.close()
    conn.close()

    for r in rows:
        total = int(r["total_days"] or 0)
        present = int(r["present_count"] or 0)
        online = int(r["online_count"] or 0)
        absent = int(r["absent_count"] or 0)
        r["total_days"] = total
        r["present_count"] = present
        r["online_count"] = online
        r["absent_count"] = absent
        r["attendance_pct"] = round(((present + online) / total) * 100, 1) if total > 0 else 0.0
    return rows


def get_project_report(batch_id: int):
    grid = get_weekly_projects_grid(batch_id)
    weeks = grid["weeks"]
    report_rows = []
    for r in grid["rows"]:
        done = sum(1 for wk in weeks if r.get(wk) == "Completed")
        pct = round((done / len(weeks)) * 100, 1) if weeks else 0.0
        report_rows.append({
            "student_code": r["student_code"],
            "student_name": r["student_name"],
            "Week 1": r["Week 1 (SQL Opt.)"],
            "Week 2": r["Week 2 (RAG Pipeline)"],
            "Week 3": r["Week 3 (Gemini App)"],
            "completed_count": f"{done} / {len(weeks)}",
            "completion_pct": pct,
        })
    return report_rows
