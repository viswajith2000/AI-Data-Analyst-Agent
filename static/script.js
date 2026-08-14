/* ============================================================
   AI Data Analyst Agent — frontend logic
============================================================ */

const uploadZone = document.getElementById("upload-zone");
const fileInput = document.getElementById("file-input");
const uploadStatus = document.getElementById("upload-status");
const datasetInfo = document.getElementById("dataset-info");
const datasetName = document.getElementById("dataset-name");
const datasetMeta = document.getElementById("dataset-meta");
const columnChips = document.getElementById("column-chips");
const previewTable = document.getElementById("preview-table");
const newDatasetBtn = document.getElementById("new-dataset-btn");

const chatWindow = document.getElementById("chat-window");
const chatEmpty = document.getElementById("chat-empty");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const sendBtn = document.getElementById("send-btn");

let datasetId = null;
let history = [];      // {role, content} pairs sent back for context
let chartCount = 0;

const CHART_COLORS = [
  "#22d3ee", "#a78bfa", "#4ade80", "#fbbf24", "#f87171",
  "#60a5fa", "#fb923c", "#e879f9", "#34d399", "#facc15",
];

/* ---------------- Upload handling ---------------- */

uploadZone.addEventListener("click", () => fileInput.click());

["dragenter", "dragover"].forEach((evt) =>
  uploadZone.addEventListener(evt, (e) => {
    e.preventDefault();
    uploadZone.classList.add("dragging");
  })
);
["dragleave", "drop"].forEach((evt) =>
  uploadZone.addEventListener(evt, (e) => {
    e.preventDefault();
    uploadZone.classList.remove("dragging");
  })
);
uploadZone.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files[0];
  if (file) uploadFile(file);
});
fileInput.addEventListener("change", () => {
  if (fileInput.files[0]) uploadFile(fileInput.files[0]);
});

newDatasetBtn.addEventListener("click", () => {
  datasetId = null;
  history = [];
  datasetInfo.classList.add("hidden");
  uploadZone.classList.remove("hidden");
  chatInput.disabled = true;
  sendBtn.disabled = true;
  chatInput.placeholder = "Upload a CSV first…";
  chatWindow.querySelectorAll(".msg, .charts-block").forEach((el) => el.remove());
  chatEmpty.classList.remove("hidden");
});

async function uploadFile(file) {
  showStatus("⏳ Uploading & reading CSV…", "info");
  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch("/upload", { method: "POST", body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Upload failed.");

    datasetId = data.dataset_id;
    history = [];
    renderDataset(data);
    showStatus(`✅ Loaded ${data.rows.toLocaleString()} rows`, "success");

    chatInput.disabled = false;
    sendBtn.disabled = false;
    chatInput.placeholder = "e.g. Which month had the highest revenue?";
    chatInput.focus();
  } catch (err) {
    showStatus("❌ " + err.message, "error");
  }
}

function showStatus(text, type) {
  uploadStatus.textContent = text;
  uploadStatus.className = `upload-status ${type}`;
}

function renderDataset(data) {
  uploadZone.classList.add("hidden");
  datasetInfo.classList.remove("hidden");

  datasetName.textContent = data.filename;
  datasetMeta.textContent = `${data.rows.toLocaleString()} rows · ${data.columns.length} columns`;

  columnChips.innerHTML = "";
  data.columns.forEach((col) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.innerHTML = `${escapeHtml(col.name)} <em>${col.dtype}</em>`;
    columnChips.appendChild(chip);
  });

  previewTable.innerHTML = "";
  const cols = data.columns.map((c) => c.name);
  const thead = document.createElement("thead");
  thead.innerHTML = `<tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`;
  previewTable.appendChild(thead);

  const tbody = document.createElement("tbody");
  data.preview.forEach((row) => {
    const tr = document.createElement("tr");
    tr.innerHTML = cols.map((c) => `<td>${escapeHtml(String(row[c] ?? ""))}</td>`).join("");
    tbody.appendChild(tr);
  });
  previewTable.appendChild(tbody);
}

/* ---------------- Chat handling ---------------- */

document.getElementById("suggestions").addEventListener("click", (e) => {
  const chip = e.target.closest(".suggestion-chip");
  if (!chip) return;
  if (!datasetId) {
    showStatus("⚠️ Upload a CSV first", "error");
    return;
  }
  chatInput.value = chip.dataset.q;
  chatForm.requestSubmit();
});

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const question = chatInput.value.trim();
  if (!question || !datasetId) return;

  chatEmpty.classList.add("hidden");
  addMessage("user", escapeHtml(question));
  chatInput.value = "";
  setBusy(true);

  const typing = addTyping();

  try {
    const res = await fetch("/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataset_id: datasetId, question, history }),
    });
    const data = await res.json();
    typing.remove();
    if (!res.ok) throw new Error(data.error || "Something went wrong.");

    addAgentMessage(data);
    history.push({ role: "user", content: question });
    history.push({ role: "assistant", content: data.answer });
  } catch (err) {
    typing.remove();
    addMessage("agent error", "⚠️ " + escapeHtml(err.message));
  } finally {
    setBusy(false);
  }
});

function setBusy(busy) {
  chatInput.disabled = busy;
  sendBtn.disabled = busy;
  if (!busy) chatInput.focus();
}

function addMessage(cls, html) {
  const div = document.createElement("div");
  div.className = `msg ${cls}`;
  div.innerHTML = html;
  chatWindow.appendChild(div);
  chatWindow.scrollTop = chatWindow.scrollHeight;
  return div;
}

function addTyping() {
  return addMessage(
    "agent typing",
    `<span class="dots"><span></span><span></span><span></span></span> Agent is analyzing…`
  );
}

function addAgentMessage(data) {
  let html = "";

  // Agent steps (collapsible code blocks)
  const codeSteps = (data.steps || []).filter((s) => s.tool === "run_python");
  if (codeSteps.length) {
    html += `<div class="steps">`;
    codeSteps.forEach((s, i) => {
      html += `
        <details class="step">
          <summary>🔧 Step ${i + 1}: agent wrote &amp; ran pandas code</summary>
          <pre class="code">${escapeHtml(s.code)}</pre>
          <p class="step-label">Output</p>
          <pre class="output">${escapeHtml(s.output)}</pre>
        </details>`;
    });
    html += `</div>`;
  }

  html += `<div class="answer">${formatMarkdown(data.answer || "")}</div>`;
  addMessage("agent", html);

  // Charts
  if (data.charts && data.charts.length) {
    const block = document.createElement("div");
    block.className = "charts-block";
    data.charts.forEach((spec) => {
      const card = document.createElement("div");
      card.className = "chart-card";
      const canvas = document.createElement("canvas");
      canvas.id = `chart-${++chartCount}`;
      card.appendChild(canvas);
      block.appendChild(card);
      renderChart(canvas, spec);
    });
    chatWindow.appendChild(block);
  }

  chatWindow.scrollTop = chatWindow.scrollHeight;
}

function renderChart(canvas, spec) {
  const isCircular = spec.chart_type === "pie" || spec.chart_type === "doughnut";

  const datasets = (spec.datasets || []).map((ds, i) => ({
    label: ds.label,
    data: ds.data,
    backgroundColor: isCircular
      ? spec.labels.map((_, j) => CHART_COLORS[j % CHART_COLORS.length] + "cc")
      : CHART_COLORS[i % CHART_COLORS.length] + (spec.chart_type === "line" ? "33" : "cc"),
    borderColor: CHART_COLORS[i % CHART_COLORS.length],
    borderWidth: 2,
    fill: spec.chart_type === "line",
    tension: 0.35,
    pointRadius: 3,
  }));

  new Chart(canvas.getContext("2d"), {
    type: spec.chart_type === "scatter" ? "scatter" : spec.chart_type,
    data: { labels: spec.labels, datasets },
    options: {
      responsive: true,
      plugins: {
        title: {
          display: true,
          text: spec.title,
          color: "#f1f5f9",
          font: { family: "Inter", size: 15, weight: "600" },
          padding: { bottom: 12 },
        },
        legend: {
          labels: { color: "#94a3b8", font: { family: "Inter" } },
        },
      },
      scales: isCircular
        ? {}
        : {
            x: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.08)" } },
            y: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.08)" } },
          },
    },
  });
}

/* ---------------- Helpers ---------------- */

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Minimal markdown: **bold**, `code`, bullet lists, line breaks
function formatMarkdown(text) {
  let html = escapeHtml(text);
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

  const lines = html.split("\n");
  let out = "";
  let inList = false;
  for (const line of lines) {
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    if (bullet) {
      if (!inList) { out += "<ul>"; inList = true; }
      out += `<li>${bullet[1]}</li>`;
    } else {
      if (inList) { out += "</ul>"; inList = false; }
      if (line.trim()) out += `<p>${line}</p>`;
    }
  }
  if (inList) out += "</ul>";
  return out;
}
