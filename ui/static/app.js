const STORAGE_KEY = "dostgpt_sessions_v2";
const THEME_KEY = "dostgpt_theme";

let appConfig = {
  llm_model: "gemini-3.8-flash",
  max_new_tokens: 5096,
  top_k_candidates: 25,
  top_k_final: 6,
  programs: [],
};

let sessions = [];
let activeSessionId = null;
let selectedProgram = "";
let activeAbortController = null;

// DOM Elements
const sidebar = document.getElementById("sidebar");
const toggleSidebarBtn = document.getElementById("toggleSidebarBtn");
const closeSidebarBtn = document.getElementById("closeSidebarBtn");
const newChatBtn = document.getElementById("newChatBtn");
const clearAllChatsBtn = document.getElementById("clearAllChatsBtn");
const programFilterList = document.getElementById("programFilterList");
const quickProgramsBar = document.getElementById("quickProgramsBar");
const conversationList = document.getElementById("conversationList");
const currentChatTitle = document.getElementById("currentChatTitle");
const activeScopeText = document.getElementById("activeScopeText");
const themeToggleBtn = document.getElementById("themeToggleBtn");
const chatScrollArea = document.getElementById("chatScrollArea");
const welcomeView = document.getElementById("welcomeView");
const starterCategoryLabel = document.getElementById("starterCategoryLabel");
const starterGrid = document.getElementById("starterGrid");
const messagesList = document.getElementById("messagesList");
const composerForm = document.getElementById("composerForm");
const messageInput = document.getElementById("messageInput");
const sendBtn = document.getElementById("sendBtn");
const stopBtn = document.getElementById("stopBtn");
const exportChatBtn = document.getElementById("exportChatBtn");
const shutdownBtn = document.getElementById("shutdownBtn");
const toastEl = document.getElementById("toast");

// --- Markdown Renderer (Safe HTML + Tables + Lists + Headings + Links) ---
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInline(text) {
  let out = escapeHtml(text);
  // Inline code
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Markdown links [label](url)
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  // Bare URLs not already inside href=""
  out = out.replace(
    /(^|[\s(])((https?:\/\/[^\s<)"']+))/g,
    '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>'
  );
  // Bold + Italic
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, "$1<em>$2</em>");
  return out;
}

function renderTable(lines) {
  const rows = lines
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim())
    )
    .filter((r) => r.length > 0);

  if (rows.length < 2) {
    return lines.map((l) => `<p>${formatInline(l)}</p>`).join("");
  }

  const header = rows[0];
  const isSeparator = (row) => row.every((c) => /^:?-{2,}:?$/.test(c) || c === "");
  const bodyRows = isSeparator(rows[1]) ? rows.slice(2) : rows.slice(1);

  let html = '<div class="table-scroll"><table><thead><tr>';
  for (const h of header) {
    html += `<th>${formatInline(h)}</th>`;
  }
  html += "</tr></thead><tbody>";
  for (const row of bodyRows) {
    if (isSeparator(row)) continue;
    html += "<tr>";
    for (let i = 0; i < header.length; i++) {
      html += `<td>${formatInline(row[i] ?? "")}</td>`;
    }
    html += "</tr>";
  }
  html += "</tbody></table></div>";
  return html;
}

function renderMarkdown(md) {
  if (!md) return "";
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      html += `<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      html += renderTable(tableLines);
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length + 1, 4);
      html += `<h${level}>${formatInline(headingMatch[2])}</h${level}>`;
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      html += `<blockquote>${quoteLines.map(formatInline).join("<br/>")}</blockquote>`;
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      html += "<ul>";
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*•]\s+/, "");
        html += `<li>${formatInline(itemText)}</li>`;
        i++;
      }
      html += "</ul>";
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      html += "<ol>";
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, "");
        html += `<li>${formatInline(itemText)}</li>`;
        i++;
      }
      html += "</ol>";
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].trim().includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    html += `<p>${paraLines.map(formatInline).join("<br/>")}</p>`;
  }

  return html;
}

// --- Toast Notification ---
let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2600);
}

// --- Theme Management ---
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY) || "dark";
  document.documentElement.setAttribute("data-theme", saved);
  themeToggleBtn.textContent = saved === "dark" ? "☀" : "🌙";
}

themeToggleBtn.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(THEME_KEY, next);
  themeToggleBtn.textContent = next === "dark" ? "☀" : "🌙";
});

// --- Session Storage ---
function loadSessions() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    sessions = raw ? JSON.parse(raw) : [];
  } catch {
    sessions = [];
  }
  if (!sessions.length) {
    createNewSession(false);
  } else {
    activeSessionId = sessions[0].id;
    selectedProgram = sessions[0].program || "";
  }
}

function saveSessions() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
  } catch (e) {
    console.warn("Could not persist sessions:", e);
  }
}

function getActiveSession() {
  return sessions.find((s) => s.id === activeSessionId) || null;
}

function createNewSession(render = true) {
  const newSession = {
    id: "chat_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    title: "New Scholarship Inquiry",
    program: selectedProgram,
    createdAt: Date.now(),
    messages: [],
  };
  sessions.unshift(newSession);
  activeSessionId = newSession.id;
  saveSessions();
  if (render) {
    renderAll();
    messageInput.focus();
  }
}

function deleteSession(id, ev) {
  if (ev) ev.stopPropagation();
  sessions = sessions.filter((s) => s.id !== id);
  if (!sessions.length) {
    createNewSession(false);
  } else if (activeSessionId === id) {
    activeSessionId = sessions[0].id;
    selectedProgram = sessions[0].program || "";
  }
  saveSessions();
  renderAll();
}

// --- Program Filter & Starter Cards ---
function getProgramMeta(key) {
  return (
    appConfig.programs.find((p) => p.key === (key || "")) ||
    appConfig.programs[0] || {
      key: "",
      short: "All Programs",
      name: "All DOST-SEI Programs",
      examples: [],
    }
  );
}

function setProgramFilter(progKey) {
  selectedProgram = progKey || "";
  const session = getActiveSession();
  if (session) {
    session.program = selectedProgram;
    saveSessions();
  }
  renderProgramFilters();
  renderWelcomeStarters();
}

function renderProgramFilters() {
  programFilterList.innerHTML = "";
  quickProgramsBar.innerHTML = "";

  const meta = getProgramMeta(selectedProgram);
  activeScopeText.textContent = meta.short || meta.name;

  for (const prog of appConfig.programs) {
    const isActive = prog.key === selectedProgram;

    // Sidebar item
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "program-filter-item" + (isActive ? " active" : "");
    btn.innerHTML = `
      <span>${escapeHtml(prog.short)}</span>
      <span class="program-cat-tag">${escapeHtml(prog.category)}</span>
    `;
    btn.addEventListener("click", () => setProgramFilter(prog.key));
    programFilterList.appendChild(btn);

    // Welcome quick chip
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "program-chip" + (isActive ? " active" : "");
    chip.textContent = prog.short;
    chip.addEventListener("click", () => setProgramFilter(prog.key));
    quickProgramsBar.appendChild(chip);
  }
}

function renderWelcomeStarters() {
  const meta = getProgramMeta(selectedProgram);
  starterCategoryLabel.textContent = `Suggested Questions — ${meta.name}`;
  starterGrid.innerHTML = "";

  for (const q of meta.examples || []) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "starter-card";
    card.innerHTML = `
      <div>${escapeHtml(q)}</div>
      <div class="starter-card-footer">
        <span>${escapeHtml(meta.short)}</span>
        <span>Ask →</span>
      </div>
    `;
    card.addEventListener("click", () => {
      messageInput.value = q;
      submitQuestion(q);
    });
    starterGrid.appendChild(card);
  }
}

// --- Render Conversations & Messages ---
function renderConversationList() {
  conversationList.innerHTML = "";
  for (const sess of sessions) {
    const item = document.createElement("div");
    item.className = "conv-item" + (sess.id === activeSessionId ? " active" : "");
    item.innerHTML = `
      <span class="conv-title" title="${escapeHtml(sess.title)}">${escapeHtml(sess.title)}</span>
      <button type="button" class="conv-delete" title="Delete conversation">✕</button>
    `;
    item.addEventListener("click", () => {
      activeSessionId = sess.id;
      selectedProgram = sess.program || "";
      renderAll();
    });
    item.querySelector(".conv-delete").addEventListener("click", (ev) => deleteSession(sess.id, ev));
    conversationList.appendChild(item);
  }
}

function buildSourcesHtml(sources) {
  if (!sources || !sources.length) return "";
  const cards = sources
    .map((s) => {
      const urlHtml =
        s.source_url && s.source_url.startsWith("http")
          ? `<a class="source-link" href="${escapeHtml(s.source_url)}" target="_blank" rel="noopener noreferrer">Official Page ↗</a>`
          : `<span>${escapeHtml(s.source_url || "")}</span>`;
      const dateHtml = s.fetched_at ? `<span>Retrieved: ${escapeHtml(s.fetched_at)}</span>` : "";
      return `
        <div class="source-card">
          <div class="source-card-top">
            <span class="source-prog-badge">${escapeHtml(s.program || "DOST")}</span>
            <span class="source-score">score: ${escapeHtml(s.rerank_score)}</span>
          </div>
          <div class="source-section-title">${escapeHtml(s.title)} — ${escapeHtml(s.section)}</div>
          <details class="source-excerpt-details">
            <summary>View retrieved excerpt</summary>
            <div class="source-excerpt-box">${escapeHtml(s.excerpt)}</div>
          </details>
          <div class="source-meta-links">
            ${dateHtml}
            ${urlHtml}
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="sources-panel">
      <details>
        <summary class="sources-toggle">📚 Retrieved DOST-SEI Sources (${sources.length})</summary>
        <div class="sources-grid">${cards}</div>
      </details>
    </div>
  `;
}

function createAssistantMessageElement(msg) {
  const row = document.createElement("div");
  row.className = "message-row assistant";
  const modelLabel = msg.model || appConfig.llm_model;

  row.innerHTML = `
    <div class="assistant-card">
      <div class="assistant-header">
        <div class="assistant-identity">
          <div class="assistant-avatar">🎓</div>
          <span class="assistant-name">DOST-GPT</span>
          <span class="model-tag">${escapeHtml(modelLabel)}</span>
        </div>
        <div class="assistant-actions">
          <button type="button" class="copy-btn">Copy</button>
        </div>
      </div>
      <div class="markdown-body">${renderMarkdown(msg.content)}</div>
      <div class="sources-Slot">${buildSourcesHtml(msg.sources)}</div>
    </div>
  `;

  const copyBtn = row.querySelector(".copy-btn");
  copyBtn.addEventListener("click", () => {
    navigator.clipboard.writeText(msg.content || "").then(() => {
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1500);
    });
  });

  return row;
}

function renderMessages() {
  const session = getActiveSession();
  if (!session || !session.messages.length) {
    currentChatTitle.textContent = "DOST-SEI Scholarship Adviser";
    welcomeView.hidden = false;
    messagesList.hidden = true;
    messagesList.innerHTML = "";
    return;
  }

  currentChatTitle.textContent = session.title;
  welcomeView.hidden = true;
  messagesList.hidden = false;
  messagesList.innerHTML = "";

  for (const msg of session.messages) {
    if (msg.role === "user") {
      const row = document.createElement("div");
      row.className = "message-row user";
      row.innerHTML = `<div class="user-bubble">${escapeHtml(msg.content)}</div>`;
      messagesList.appendChild(row);
    } else {
      messagesList.appendChild(createAssistantMessageElement(msg));
    }
  }
  chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
}

function renderAll() {
  renderProgramFilters();
  renderWelcomeStarters();
  renderConversationList();
  renderMessages();
}

// --- Streaming Question Submission ---
function setGeneratingState(isGenerating) {
  sendBtn.disabled = isGenerating;
  stopBtn.hidden = !isGenerating;
}

async function submitQuestion(rawQuestion) {
  const question = (rawQuestion ?? messageInput.value).trim();
  if (!question || activeAbortController) return;

  const session = getActiveSession();
  if (!session) return;

  // Snapshot prior turns before pushing the new user turn
  const priorHistory = session.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  if (!session.messages.length) {
    session.title = question.length > 48 ? question.slice(0, 48) + "…" : question;
  }

  session.messages.push({ role: "user", content: question });
  const assistantMsg = {
    role: "assistant",
    content: "",
    sources: [],
    model: appConfig.llm_model,
  };
  session.messages.push(assistantMsg);
  saveSessions();

  messageInput.value = "";
  messageInput.style.height = "auto";
  renderConversationList();
  renderMessages();

  const lastRow = messagesList.lastElementChild;
  const bodyEl = lastRow.querySelector(".markdown-body");
  const sourcesSlot = lastRow.querySelector(".sources-Slot");
  bodyEl.innerHTML = `<div class="streaming-indicator"><span class="pulse-dot"></span><span>Retrieving official DOST-SEI documents &amp; generating answer…</span></div>`;

  activeAbortController = new AbortController();
  setGeneratingState(true);

  try {
    const resp = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: question,
        history: priorHistory,
        program: selectedProgram || null,
      }),
      signal: activeAbortController.signal,
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`Server returned HTTP ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";

      for (const block of parts) {
        const dataLine = block
          .split("\n")
          .find((l) => l.startsWith("data: "));
        if (!dataLine) continue;

        const payload = JSON.parse(dataLine.slice(6));
        if (payload.type === "sources") {
          assistantMsg.sources = payload.sources || [];
          assistantMsg.model = payload.model || appConfig.llm_model;
          sourcesSlot.innerHTML = buildSourcesHtml(assistantMsg.sources);
        } else if (payload.type === "token") {
          assistantMsg.content += payload.text || "";
          bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
          chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
        } else if (payload.type === "done") {
          if (payload.answer && !assistantMsg.content) {
            assistantMsg.content = payload.answer;
          }
          bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
        } else if (payload.type === "error") {
          assistantMsg.content = payload.message || "Error generating response.";
          bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
        }
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      if (!assistantMsg.content) {
        assistantMsg.content = "*Generation stopped by user.*";
      }
      bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
    } else {
      console.error("Streaming error:", err);
      assistantMsg.content =
        "Sorry, I encountered a connection error while generating the response. Please try again.";
      bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
    }
  } finally {
    activeAbortController = null;
    setGeneratingState(false);
    saveSessions();
    chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
  }
}

// --- Event Listeners ---
composerForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitQuestion();
});

messageInput.addEventListener("input", () => {
  messageInput.style.height = "auto";
  messageInput.style.height = Math.min(messageInput.scrollHeight, 160) + "px";
});

messageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submitQuestion();
  }
});

stopBtn.addEventListener("click", () => {
  if (activeAbortController) {
    activeAbortController.abort();
  }
});

newChatBtn.addEventListener("click", () => createNewSession(true));

clearAllChatsBtn.addEventListener("click", () => {
  sessions = [];
  createNewSession(true);
  showToast("Cleared conversation history");
});

toggleSidebarBtn.addEventListener("click", () => {
  sidebar.classList.toggle("collapsed");
});

closeSidebarBtn.addEventListener("click", () => {
  sidebar.classList.add("collapsed");
});

exportChatBtn.addEventListener("click", () => {
  const session = getActiveSession();
  if (!session || !session.messages.length) {
    showToast("No messages in current chat to export");
    return;
  }
  const lines = [`# ${session.title}\n`];
  for (const m of session.messages) {
    const roleHeader = m.role === "user" ? "## 👤 Student" : `## 🎓 DOST-GPT (${m.model || appConfig.llm_model})`;
    lines.push(`${roleHeader}\n\n${m.content}\n`);
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${session.title.replace(/[^a-z0-9-_]+/gi, "_").toLowerCase()}.md`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("Exported conversation as Markdown");
});

shutdownBtn.addEventListener("click", async () => {
  try {
    const resp = await fetch("/api/shutdown", { method: "POST" });
    const data = await resp.json();
    showToast(data.status || "Shutting down server…");
  } catch {
    showToast("Server shut down.");
  }
});

// --- Bootstrap ---
async function init() {
  initTheme();
  try {
    const resp = await fetch("/api/config");
    if (resp.ok) {
      appConfig = await resp.json();
      document.getElementById("cfgModel").textContent = appConfig.llm_model;
      document.getElementById("cfgMaxTokens").textContent = String(appConfig.max_new_tokens);
      document.getElementById("cfgRetrieval").textContent =
        `Hybrid BM25 + Cosine (${appConfig.top_k_candidates} → ${appConfig.top_k_final})`;
    }
  } catch (e) {
    console.warn("Could not load /api/config:", e);
  }
  loadSessions();
  renderAll();
}

init();
