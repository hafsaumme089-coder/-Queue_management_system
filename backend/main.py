from contextlib import asynccontextmanager
from datetime import datetime
import os
import smtplib
from email.mime.text import MIMEText
import sqlite3
from typing import List, Optional
from urllib import parse, request
import base64

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import numpy as np
from pydantic import BaseModel
from sklearn.ensemble import RandomForestRegressor

DB_PATH = "queue_predictor.db"
COMPLEXITY_MAP = {"General": 1, "Priority": 2, "Technical": 3}


# --- 1. SQLite Database Layer ---
def get_db():
  conn = sqlite3.connect(DB_PATH, check_same_thread=False)
  conn.row_factory = sqlite3.Row
  return conn


def init_db():
  conn = get_db()
  cur = conn.cursor()
  cur.execute("""
        CREATE TABLE IF NOT EXISTS tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_number TEXT UNIQUE NOT NULL,
            customer_name TEXT NOT NULL,
            email TEXT DEFAULT '',
            phone TEXT DEFAULT '',
            service_type TEXT NOT NULL,
            complexity INTEGER NOT NULL,
            status TEXT NOT NULL,
            predicted_wait_mins REAL NOT NULL,
            joined_at TEXT NOT NULL
        )
    """)
  cur.execute("""
        CREATE TABLE IF NOT EXISTS queue_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            hour INTEGER NOT NULL,
            waiting_count INTEGER NOT NULL,
            active_counters INTEGER NOT NULL,
            avg_wait_mins REAL NOT NULL
        )
    """)
  cur.execute("""
        CREATE TABLE IF NOT EXISTS alert_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_number TEXT NOT NULL,
            channel TEXT NOT NULL,
            recipient TEXT NOT NULL,
            message TEXT NOT NULL,
            sent_at TEXT NOT NULL
        )
    """)
  cur.execute("""
        CREATE TABLE IF NOT EXISTS app_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
    """)
  cur.execute(
      "INSERT OR IGNORE INTO app_state (key, value) VALUES ('active_counters', '2')"
  )
  cur.execute(
      "INSERT OR IGNORE INTO app_state (key, value) VALUES ('token_counter', '100')"
  )
  conn.commit()
  conn.close()


def get_state_int(key: str, default: int) -> int:
  conn = get_db()
  row = conn.execute(
      "SELECT value FROM app_state WHERE key = ?", (key,)
  ).fetchone()
  conn.close()
  return int(row["value"]) if row else default


def set_state_int(key: str, value: int):
  conn = get_db()
  conn.execute(
      "INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)",
      (key, str(value)),
  )
  conn.commit()
  conn.close()


# --- 2. SMS & Email Notification Service ---
def log_alert(token_number: str, channel: str, recipient: str, message: str):
  conn = get_db()
  conn.execute(
      """
        INSERT INTO alert_logs (token_number, channel, recipient, message, sent_at)
        VALUES (?, ?, ?, ?, ?)
    """,
      (
          token_number,
          channel,
          recipient,
          message,
          datetime.now().strftime("%H:%M:%S"),
      ),
  )
  conn.commit()
  conn.close()


def send_email_alert(to_email: str, token_number: str, message: str):
  if not to_email.strip():
    return
  smtp_host = os.getenv("SMTP_HOST")
  smtp_port = int(os.getenv("SMTP_PORT", "587"))
  smtp_user = os.getenv("SMTP_USER")
  smtp_pass = os.getenv("SMTP_PASS")
  smtp_from = os.getenv("SMTP_FROM", smtp_user or "noreply@smartqueue.local")

  if smtp_host and smtp_user and smtp_pass:
    try:
      msg = MIMEText(message)
      msg["Subject"] = f"AI Smart Queue Alert - Token {token_number}"
      msg["From"] = smtp_from
      msg["To"] = to_email
      with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
        server.starttls()
        server.login(smtp_user, smtp_pass)
        server.send_message(msg)
      log_alert(token_number, "EMAIL", to_email, f"[SENT] {message}")
      return
    except Exception as exc:
      log_alert(
          token_number, "EMAIL", to_email, f"[SMTP_ERR: {exc}] {message}"
      )
      return

  log_alert(token_number, "EMAIL", to_email, f"[SIMULATED] {message}")


def send_sms_alert(to_phone: str, token_number: str, message: str):
  if not to_phone.strip():
    return
  sid = os.getenv("TWILIO_ACCOUNT_SID")
  token = os.getenv("TWILIO_AUTH_TOKEN")
  from_num = os.getenv("TWILIO_FROM_NUMBER")

  if sid and token and from_num:
    try:
      url = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"
      data = parse.urlencode(
          {"From": from_num, "To": to_phone, "Body": message}
      ).encode("utf-8")
      auth = base64.b64encode(f"{sid}:{token}".encode("utf-8")).decode("ascii")
      req = request.Request(
          url,
          data=data,
          headers={
              "Authorization": f"Basic {auth}",
              "Content-Type": "application/x-www-form-urlencoded",
          },
          method="POST",
      )
      with request.urlopen(req, timeout=10):
        pass
      log_alert(token_number, "SMS", to_phone, f"[SENT] {message}")
      return
    except Exception as exc:
      log_alert(token_number, "SMS", to_phone, f"[SMS_ERR: {exc}] {message}")
      return

  log_alert(token_number, "SMS", to_phone, f"[SIMULATED] {message}")


def notify_customer(token_row: sqlite3.Row, message: str):
  send_email_alert(token_row["email"], token_row["token_number"], message)
  send_sms_alert(token_row["phone"], token_row["token_number"], message)


# --- 3. AI Wait-Time & Peak-Hour Predictor ---
class WaitTimePredictor:

  def __init__(self):
    self.model = RandomForestRegressor(n_estimators=60, random_state=42)
    self._train_initial_model()

  def _hourly_traffic_multiplier(self, hour: int) -> float:
    # Peak windows: 11 AM - 2 PM (lunch rush) and 5 PM - 7 PM (evening rush)
    if 11 <= hour <= 14:
      return 1.4
    if 17 <= hour <= 19:
      return 1.3
    if 8 <= hour <= 9:
      return 1.15
    return 0.9

  def _train_initial_model(self):
    np.random.seed(42)
    X = np.column_stack([
        np.random.randint(0, 50, 600),
        np.random.randint(1, 6, 600),
        np.random.randint(8, 21, 600),
        np.random.randint(1, 4, 600),
    ])
    mults = np.array([self._hourly_traffic_multiplier(int(h)) for h in X[:, 2]])
    y = (
        (X[:, 0] * (X[:, 3] * 3.5) / X[:, 1]) * mults
        + np.random.normal(0, 1.5, 600)
    ).clip(min=1)
    self.model.fit(X, y)

  def predict(
      self,
      people_ahead: int,
      active_counters: int,
      complexity: int,
      hour: Optional[int] = None,
  ) -> float:
    target_hour = datetime.now().hour if hour is None else hour
    features = np.array(
        [[people_ahead, max(1, active_counters), target_hour, complexity]]
    )
    prediction = self.model.predict(features)[0]
    return round(float(prediction), 1)

  def forecast_peak_hours(self, active_counters: int) -> List[dict]:
    current_hour = datetime.now().hour
    hourly = []
    for h in range(8, 21):
      base_load = int(round(18 * self._hourly_traffic_multiplier(h)))
      pred_wait = self.predict(
          people_ahead=max(1, base_load // 2),
          active_counters=active_counters,
          complexity=2,
          hour=h,
      )
      crowd_score = min(100, int(round(self._hourly_traffic_multiplier(h) * 65)))
      label = (
          f"{h}:00"
          if h < 12
          else ("12:00 PM" if h == 12 else f"{h - 12}:00 PM")
      )
      if h < 12:
        label = f"{h}:00 AM"
      hourly.append({
          "hour": h,
          "label": label,
          "expected_crowd_score": crowd_score,
          "predicted_wait_mins": pred_wait,
          "is_peak": crowd_score >= 80,
          "is_current": h == current_hour,
      })
    return hourly


predictor = WaitTimePredictor()


def recalculate_predictions():
  active_counters = get_state_int("active_counters", 2)
  conn = get_db()
  waiting_rows = conn.execute(
      "SELECT id, complexity FROM tokens WHERE status = 'waiting' ORDER BY id ASC"
  ).fetchall()
  for idx, row in enumerate(waiting_rows):
    est = predictor.predict(
        people_ahead=idx,
        active_counters=active_counters,
        complexity=row["complexity"],
    )
    conn.execute(
        "UPDATE tokens SET predicted_wait_mins = ? WHERE id = ?",
        (est, row["id"]),
    )
  conn.commit()
  conn.close()


def record_snapshot():
  active_counters = get_state_int("active_counters", 2)
  conn = get_db()
  waiting_rows = conn.execute(
      "SELECT predicted_wait_mins FROM tokens WHERE status = 'waiting'"
  ).fetchall()
  waiting_count = len(waiting_rows)
  avg_wait = (
      round(
          sum(r["predicted_wait_mins"] for r in waiting_rows) / waiting_count,
          1,
      )
      if waiting_count > 0
      else 0.0
  )
  now = datetime.now()
  conn.execute(
      """
        INSERT INTO queue_snapshots (timestamp, hour, waiting_count, active_counters, avg_wait_mins)
        VALUES (?, ?, ?, ?, ?)
    """,
      (now.strftime("%H:%M:%S"), now.hour, waiting_count, active_counters, avg_wait),
  )
  conn.commit()
  conn.close()


def build_crowd_heatmap(active_counters: int) -> List[dict]:
  # 4 service zones x 5 time slots (Morning, Midday Peak, Afternoon, Evening Peak, Night)
  zones = [
      ("Zone A: General Kiosk", 1),
      ("Zone B: Priority Desk", 2),
      ("Zone C: Tech Support", 3),
      ("Zone D: Waiting Lounge", 2),
  ]
  slots = [
      ("09:00", 9),
      ("12:30", 12),
      ("15:00", 15),
      ("18:00", 18),
      ("20:00", 20),
  ]
  conn = get_db()
  live_waiting = conn.execute(
      "SELECT service_type, COUNT(*) as cnt FROM tokens WHERE status = 'waiting' GROUP BY service_type"
  ).fetchall()
  conn.close()
  live_map = {r["service_type"]: r["cnt"] for r in live_waiting}

  now_hour = datetime.now().hour
  cells = []
  for z_idx, (zone_name, comp) in enumerate(zones):
    for s_idx, (slot_label, slot_hour) in enumerate(slots):
      base_density = int(
          round(predictor._hourly_traffic_multiplier(slot_hour) * (42 + z_idx * 10))
      )
      live_boost = 0
      if abs(now_hour - slot_hour) <= 1:
        service_key = ["General", "Priority", "Technical"][min(z_idx, 2)]
        live_boost = live_map.get(service_key, 0) * 8
      density = max(
          10,
          min(
              100,
              base_density
              + live_boost
              - (active_counters - 2) * 5
              + ((z_idx + s_idx) * 3) % 9,
          ),
      )
      cells.append({
          "zone": zone_name,
          "slot": slot_label,
          "density": density,
      })
  return cells


@asynccontextmanager
async def lifespan(app: FastAPI):
  init_db()
  recalculate_predictions()
  record_snapshot()
  yield


app = FastAPI(title="AI Smart Queue Predictor API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class JoinQueueRequest(BaseModel):
  customer_name: str
  email: str = ""
  phone: str = ""
  service_type: str


class TokenResponse(BaseModel):
  token_number: str
  customer_name: str
  email: str
  phone: str
  service_type: str
  complexity: int
  status: str
  predicted_wait_mins: float
  joined_at: str


@app.get("/api/queue")
def get_queue_status():
  recalculate_predictions()
  active_counters = get_state_int("active_counters", 2)
  conn = get_db()
  tokens = [
      dict(r)
      for r in conn.execute("SELECT * FROM tokens ORDER BY id ASC").fetchall()
  ]
  snapshots = [
      dict(r)
      for r in conn.execute(
          "SELECT * FROM queue_snapshots ORDER BY id DESC LIMIT 12"
      ).fetchall()
  ]
  alerts = [
      dict(r)
      for r in conn.execute(
          "SELECT * FROM alert_logs ORDER BY id DESC LIMIT 15"
      ).fetchall()
  ]
  conn.close()

  snapshots.reverse()
  waiting = [t for t in tokens if t["status"] == "waiting"]
  next_wait = predictor.predict(len(waiting), active_counters, 1)
  peak_forecast = predictor.forecast_peak_hours(active_counters)
  peak_hours = [p["label"] for p in peak_forecast if p["is_peak"]]

  return {
      "active_counters": active_counters,
      "total_waiting": len(waiting),
      "estimated_new_wait_mins": next_wait,
      "peak_hours": peak_hours,
      "peak_forecast": peak_forecast,
      "crowd_heatmap": build_crowd_heatmap(active_counters),
      "snapshots": snapshots,
      "alerts": alerts,
      "queue": tokens,
  }


@app.post("/api/queue/join", response_model=TokenResponse)
def join_queue(req: JoinQueueRequest):
  if req.service_type not in COMPLEXITY_MAP:
    raise HTTPException(status_code=400, detail="Invalid service type")

  active_counters = get_state_int("active_counters", 2)
  token_counter = get_state_int("token_counter", 100) + 1
  set_state_int("token_counter", token_counter)

  complexity = COMPLEXITY_MAP[req.service_type]
  conn = get_db()
  waiting_count = conn.execute(
      "SELECT COUNT(*) as c FROM tokens WHERE status = 'waiting'"
  ).fetchone()["c"]
  est_wait = predictor.predict(waiting_count, active_counters, complexity)
  token_number = f"A-{token_counter}"
  joined_at = datetime.now().strftime("%H:%M:%S")

  conn.execute(
      """
        INSERT INTO tokens (token_number, customer_name, email, phone, service_type, complexity, status, predicted_wait_mins, joined_at)
        VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?)
    """,
      (
          token_number,
          req.customer_name.strip(),
          req.email.strip(),
          req.phone.strip(),
          req.service_type,
          complexity,
          est_wait,
          joined_at,
      ),
  )
  conn.commit()
  row = conn.execute(
      "SELECT * FROM tokens WHERE token_number = ?", (token_number,)
  ).fetchone()
  conn.close()

  notify_customer(
      row,
      f"Token {token_number} issued for {req.service_type}. Estimated wait: {est_wait} mins.",
  )
  record_snapshot()
  return dict(row)


@app.post("/api/queue/next")
def serve_next():
  active_counters = get_state_int("active_counters", 2)
  conn = get_db()
  serving = conn.execute(
      "SELECT * FROM tokens WHERE status = 'serving' ORDER BY id ASC"
  ).fetchall()
  if len(serving) >= active_counters and serving:
    conn.execute("DELETE FROM tokens WHERE id = ?", (serving[0]["id"],))

  next_waiting = conn.execute(
      "SELECT * FROM tokens WHERE status = 'waiting' ORDER BY id ASC LIMIT 1"
  ).fetchone()
  if not next_waiting:
    conn.commit()
    conn.close()
    raise HTTPException(status_code=404, detail="No customers waiting in queue")

  conn.execute(
      "UPDATE tokens SET status = 'serving', predicted_wait_mins = 0.0 WHERE id = ?",
      (next_waiting["id"],),
  )

  # Alert the customer right behind them (position 1 in waiting)
  upcoming = conn.execute(
      "SELECT * FROM tokens WHERE status = 'waiting' ORDER BY id ASC LIMIT 1"
  ).fetchone()
  conn.commit()
  conn.close()

  notify_customer(
      next_waiting,
      f"It's your turn! Please proceed to a counter for Token {next_waiting['token_number']}.",
  )
  if upcoming:
    notify_customer(
        upcoming,
        f"Heads up {upcoming['customer_name']}: Token {upcoming['token_number']} is next in line (~{upcoming['predicted_wait_mins']} min).",
    )

  recalculate_predictions()
  record_snapshot()
  return {"message": f"Now serving {next_waiting['token_number']}"}


@app.patch("/api/counters/{count}")
def update_counters(count: int):
  if count < 1 or count > 10:
    raise HTTPException(
        status_code=400, detail="Counters must be between 1 and 10"
    )
  set_state_int("active_counters", count)
  recalculate_predictions()
  record_snapshot()
  return {"active_counters": count}