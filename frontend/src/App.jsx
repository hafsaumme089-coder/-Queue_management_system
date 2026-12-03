import React, { useState, useEffect } from "react";

const API_BASE = "http://localhost:8000/api";

function getHeatColor(density) {
  if (density >= 80) return { bg: "#dc2626", text: "#ffffff" };
  if (density >= 60) return { bg: "#f97316", text: "#ffffff" };
  if (density >= 40) return { bg: "#eab308", text: "#0f172a" };
  return { bg: "#22c55e", text: "#0f172a" };
}

function LiveSnapshotChart({ snapshots }) {
  const width = 520;
  const height = 180;
  const pad = 28;

  if (!snapshots || snapshots.length < 2) {
    return (
      <p style={styles.muted}>
        Collecting live queue history snapshots... join or call customers to plot trends.
      </p>
    );
  }

  const maxWait = Math.max(5, ...snapshots.map((s) => s.avg_wait_mins));
  const maxWaiting = Math.max(3, ...snapshots.map((s) => s.waiting_count));

  const getX = (idx) =>
    pad + (idx / (snapshots.length - 1)) * (width - pad * 2);
  const getWaitY = (val) =>
    height - pad - (val / maxWait) * (height - pad * 2);
  const getCountY = (val) =>
    height - pad - (val / maxWaiting) * (height - pad * 2);

  const waitPoints = snapshots
    .map((s, i) => `${getX(i)},${getWaitY(s.avg_wait_mins)}`)
    .join(" ");
  const countPoints = snapshots
    .map((s, i) => `${getX(i)},${getCountY(s.waiting_count)}`)
    .join(" ");

  return (
    <div>
      <div style={styles.legendRow}>
        <span><strong style={{ color: "#2563eb" }}>—</strong> Avg Wait (mins)</span>
        <span><strong style={{ color: "#16a34a" }}>—</strong> Waiting Count</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", height: "auto" }}>
        <line
          x1={pad}
          y1={height - pad}
          x2={width - pad}
          y2={height - pad}
          stroke="#cbd5e1"
          strokeWidth="1.5"
        />
        <line
          x1={pad}
          y1={pad}
          x2={pad}
          y2={height - pad}
          stroke="#cbd5e1"
          strokeWidth="1.5"
        />
        <polyline
          fill="none"
          stroke="#2563eb"
          strokeWidth="2.5"
          points={waitPoints}
        />
        <polyline
          fill="none"
          stroke="#16a34a"
          strokeWidth="2.5"
          strokeDasharray="4 2"
          points={countPoints}
        />
        {snapshots.map((s, i) => (
          <g key={s.id || i}>
            <circle cx={getX(i)} cy={getWaitY(s.avg_wait_mins)} r="3.5" fill="#2563eb" />
            <text
              x={getX(i)}
              y={height - 8}
              textAnchor="middle"
              fontSize="9"
              fill="#475569"
            >
              {s.timestamp.slice(0, 5)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export default function App() {
  const [queueData, setQueueData] = useState({
    active_counters: 2,
    total_waiting: 0,
    estimated_new_wait_mins: 0,
    peak_hours: [],
    peak_forecast: [],
    crowd_heatmap: [],
    snapshots: [],
    alerts: [],
    queue: [],
  });
  const [customerName, setCustomerName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [serviceType, setServiceType] = useState("General");
  const [loading, setLoading] = useState(false);

  const fetchQueue = async () => {
    try {
      const res = await fetch(`${API_BASE}/queue`);
      if (!res.ok) return;
      const data = await res.json();
      setQueueData(data);
    } catch (err) {
      console.error("Failed to fetch queue:", err);
    }
  };

  useEffect(() => {
    fetchQueue();
    const interval = setInterval(fetchQueue, 4000);
    return () => clearInterval(interval);
  }, []);

  const handleJoin = async (e) => {
    e.preventDefault();
    if (!customerName.trim()) return;
    setLoading(true);
    try {
      await fetch(`${API_BASE}/queue/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_name: customerName,
          email,
          phone,
          service_type: serviceType,
        }),
      });
      setCustomerName("");
      setEmail("");
      setPhone("");
      await fetchQueue();
    } catch (err) {
      console.error("Error joining queue:", err);
    }
    setLoading(false);
  };

  const handleServeNext = async () => {
    try {
      await fetch(`${API_BASE}/queue/next`, { method: "POST" });
      await fetchQueue();
    } catch (err) {
      console.error("Error calling next customer:", err);
    }
  };

  const handleCounterChange = async (delta) => {
    const updated = Math.max(1, Math.min(10, queueData.active_counters + delta));
    try {
      await fetch(`${API_BASE}/counters/${updated}`, { method: "PATCH" });
      await fetchQueue();
    } catch (err) {
      console.error("Error updating counters:", err);
    }
  };

  const zones = [...new Set(queueData.crowd_heatmap.map((c) => c.zone))];
  const slots = [...new Set(queueData.crowd_heatmap.map((c) => c.slot))];

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1 style={styles.h1}>AI Smart Queue Predictor</h1>
            <p style={styles.subtitle}>
              SQLite Persistence • Peak-Hour Forecasting • Crowd Heatmap • SMS & Email Alerts
            </p>
          </div>
          <div style={styles.peakPill}>
            Peak Hours: {queueData.peak_hours.length ? queueData.peak_hours.join(", ") : "Off-Peak"}
          </div>
        </header>

        {/* Top KPI Cards */}
        <div style={styles.metricsGrid}>
          <div style={styles.card}>
            <h3 style={styles.h3}>People Waiting</h3>
            <p style={styles.metricValue}>{queueData.total_waiting}</p>
          </div>
          <div style={styles.card}>
            <h3 style={styles.h3}>AI Predicted Wait (New Entry)</h3>
            <p style={styles.metricValue}>{queueData.estimated_new_wait_mins} mins</p>
          </div>
          <div style={styles.card}>
            <h3 style={styles.h3}>Active Service Counters</h3>
            <div style={styles.counterControls}>
              <button onClick={() => handleCounterChange(-1)} style={styles.smallBtn}>-</button>
              <span style={styles.metricValue}>{queueData.active_counters}</span>
              <button onClick={() => handleCounterChange(1)} style={styles.smallBtn}>+</button>
            </div>
          </div>
        </div>

        {/* Kiosk + Live Queue Board */}
        <div style={styles.mainGrid}>
          <div style={styles.panel}>
            <h2 style={styles.h2}>Join Virtual Queue</h2>
            <form onSubmit={handleJoin} style={styles.form}>
              <input
                type="text"
                placeholder="Full Name *"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                style={styles.input}
                required
              />
              <input
                type="email"
                placeholder="Email for Alerts (optional)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={styles.input}
              />
              <input
                type="tel"
                placeholder="Phone for SMS Alerts (optional)"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                style={styles.input}
              />
              <select
                value={serviceType}
                onChange={(e) => setServiceType(e.target.value)}
                style={styles.input}
              >
                <option value="General">General Inquiry (Fast)</option>
                <option value="Priority">Priority / Account Support</option>
                <option value="Technical">Technical Consultation (Complex)</option>
              </select>
              <button type="submit" disabled={loading} style={styles.primaryBtn}>
                {loading ? "Predicting..." : "Get Smart Token"}
              </button>
            </form>

            <hr style={styles.divider} />
            <h3 style={styles.h3}>Staff Operations</h3>
            <button onClick={handleServeNext} style={styles.actionBtn}>
              Call Next Customer
            </button>
          </div>

          <div style={styles.panel}>
            <h2 style={styles.h2}>Live Queue & AI Forecasts</h2>
            {queueData.queue.length === 0 ? (
              <p style={styles.muted}>No active tokens in the queue.</p>
            ) : (
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Token</th>
                    <th style={styles.th}>Name</th>
                    <th style={styles.th}>Service</th>
                    <th style={styles.th}>Status</th>
                    <th style={styles.th}>AI Est. Wait</th>
                  </tr>
                </thead>
                <tbody>
                  {queueData.queue.map((item) => (
                    <tr key={item.token_number}>
                      <td style={styles.td}><strong>{item.token_number}</strong></td>
                      <td style={styles.td}>{item.customer_name}</td>
                      <td style={styles.td}>{item.service_type}</td>
                      <td style={styles.td}>
                        <span
                          style={{
                            ...styles.badge,
                            backgroundColor: item.status === "serving" ? "#16a34a" : "#eab308",
                            color: item.status === "serving" ? "#ffffff" : "#0f172a",
                          }}
                        >
                          {item.status.toUpperCase()}
                        </span>
                      </td>
                      <td style={styles.td}>
                        {item.status === "serving" ? "Now" : `${item.predicted_wait_mins} min`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Live Chart & Peak Hour Prediction */}
        <div style={{ ...styles.mainGrid, marginTop: "24px" }}>
          <div style={styles.panel}>
            <h2 style={styles.h2}>Live Queue Trend Chart</h2>
            <LiveSnapshotChart snapshots={queueData.snapshots} />
          </div>

          <div style={styles.panel}>
            <h2 style={styles.h2}>Peak-Hour Wait Prediction (8 AM – 8 PM)</h2>
            <div style={styles.peakBars}>
              {queueData.peak_forecast.map((p) => (
                <div key={p.hour} style={styles.peakBarCol}>
                  <span style={styles.peakBarVal}>{p.predicted_wait_mins}m</span>
                  <div style={styles.peakBarTrack}>
                    <div
                      style={{
                        height: `${Math.min(100, p.expected_crowd_score)}%`,
                        width: "100%",
                        backgroundColor: p.is_current
                          ? "#2563eb"
                          : p.is_peak
                          ? "#dc2626"
                          : "#94a3b8",
                        borderRadius: "4px 4px 0 0",
                      }}
                    />
                  </div>
                  <span style={styles.peakBarLabel}>{p.hour}h</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Crowd Density Heatmap & SMS/Email Alert Log */}
        <div style={{ ...styles.mainGrid, marginTop: "24px" }}>
          <div style={styles.panel}>
            <h2 style={styles.h2}>Crowd Density Heatmap</h2>
            <div style={{ overflowX: "auto" }}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Zone</th>
                    {slots.map((s) => (
                      <th key={s} style={{ ...styles.th, textAlign: "center" }}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {zones.map((zone) => (
                    <tr key={zone}>
                      <td style={styles.td}><strong>{zone}</strong></td>
                      {slots.map((slot) => {
                        const cell = queueData.crowd_heatmap.find(
                          (c) => c.zone === zone && c.slot === slot
                        );
                        const density = cell ? cell.density : 20;
                        const palette = getHeatColor(density);
                        return (
                          <td key={slot} style={{ padding: "6px", textAlign: "center" }}>
                            <div
                              style={{
                                backgroundColor: palette.bg,
                                color: palette.text,
                                padding: "8px 6px",
                                borderRadius: "6px",
                                fontWeight: "700",
                                fontSize: "12px",
                              }}
                            >
                              {density}%
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={styles.panel}>
            <h2 style={styles.h2}>SMS & Email Notification Log</h2>
            {queueData.alerts.length === 0 ? (
              <p style={styles.muted}>
                Enter an email or phone number when joining to trigger turn & wait alerts.
              </p>
            ) : (
              <div style={styles.alertList}>
                {queueData.alerts.map((a) => (
                  <div key={a.id} style={styles.alertItem}>
                    <div style={styles.alertMeta}>
                      <strong>[{a.channel}]</strong> {a.token_number} → {a.recipient} ({a.sent_at})
                    </div>
                    <div style={styles.alertMsg}>{a.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const styles = {
  page: { backgroundColor: "#f1f5f9", minHeight: "100vh", padding: "24px 16px", color: "#0f172a" },
  container: { fontFamily: "system-ui, sans-serif", maxWidth: "1200px", margin: "0 auto", color: "#0f172a" },
  header: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px", marginBottom: "24px", borderBottom: "2px solid #cbd5e1", paddingBottom: "14px" },
  h1: { margin: 0, fontSize: "28px", color: "#0f172a" },
  h2: { marginTop: 0, marginBottom: "14px", fontSize: "19px", color: "#0f172a" },
  h3: { marginTop: 0, marginBottom: "10px", fontSize: "15px", color: "#1e293b" },
  subtitle: { margin: "4px 0 0", color: "#475569", fontSize: "14px" },
  muted: { color: "#475569", fontSize: "14px" },
  peakPill: { backgroundColor: "#fee2e2", color: "#991b1b", border: "1px solid #fca5a5", padding: "8px 14px", borderRadius: "999px", fontWeight: "700", fontSize: "13px" },
  metricsGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px", marginBottom: "24px" },
  card: { background: "#ffffff", padding: "20px", borderRadius: "10px", border: "1px solid #cbd5e1", textAlign: "center", color: "#0f172a" },
  metricValue: { fontSize: "28px", fontWeight: "700", margin: "8px 0", color: "#0f172a" },
  counterControls: { display: "flex", justifyContent: "center", alignItems: "center", gap: "16px" },
  mainGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "24px" },
  panel: { background: "#ffffff", padding: "20px", borderRadius: "10px", border: "1px solid #cbd5e1", color: "#0f172a" },
  form: { display: "flex", flexDirection: "column", gap: "10px" },
  input: { padding: "10px", borderRadius: "6px", border: "1px solid #94a3b8", fontSize: "14px", color: "#0f172a", backgroundColor: "#ffffff" },
  primaryBtn: { padding: "12px", background: "#2563eb", color: "#ffffff", border: "none", borderRadius: "6px", fontWeight: "600", cursor: "pointer" },
  actionBtn: { width: "100%", padding: "12px", background: "#0f172a", color: "#ffffff", border: "none", borderRadius: "6px", fontWeight: "600", cursor: "pointer" },
  smallBtn: { padding: "6px 14px", fontSize: "18px", borderRadius: "6px", border: "1px solid #94a3b8", backgroundColor: "#f8fafc", color: "#0f172a", cursor: "pointer" },
  divider: { margin: "20px 0", border: "0", borderTop: "1px solid #e2e8f0" },
  table: { width: "100%", borderCollapse: "collapse" },
  th: { textAlign: "left", padding: "10px", borderBottom: "2px solid #cbd5e1", fontSize: "13px", color: "#0f172a" },
  td: { padding: "10px", borderBottom: "1px solid #e2e8f0", fontSize: "13px", color: "#0f172a" },
  badge: { padding: "4px 8px", borderRadius: "12px", fontSize: "11px", fontWeight: "700" },
  legendRow: { display: "flex", gap: "18px", fontSize: "12px", color: "#334155", marginBottom: "6px" },
  peakBars: { display: "flex", alignItems: "flex-end", gap: "6px", height: "160px", paddingTop: "20px" },
  peakBarCol: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", height: "100%" },
  peakBarVal: { fontSize: "10px", color: "#334155", marginBottom: "4px" },
  peakBarTrack: { flex: 1, width: "100%", backgroundColor: "#f1f5f9", borderRadius: "4px", display: "flex", alignItems: "flex-end", overflow: "hidden" },
  peakBarLabel: { fontSize: "10px", color: "#475569", marginTop: "4px" },
  alertList: { display: "flex", flexDirection: "column", gap: "8px", maxHeight: "240px", overflowY: "auto" },
  alertItem: { padding: "10px", borderRadius: "6px", backgroundColor: "#f8fafc", border: "1px solid #e2e8f0" },
  alertMeta: { fontSize: "12px", color: "#334155", marginBottom: "2px" },
  alertMsg: { fontSize: "13px", color: "#0f172a" },
};