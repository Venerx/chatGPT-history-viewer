"use strict";

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  q: "",
  offset: 0,
  total: 0,
  allConvs: [], // accumulated conversations for grouped rendering
  activeId: null,
  loading: false,
  cleanArtifacts: localStorage.getItem("artifact-cleaning-enabled") !== "0",
  cleanArtifactsMode:
    localStorage.getItem("artifact-cleaning-mode") || "persist",
  parseHealthVisible: localStorage.getItem("parse-health-visible") !== "0",
  parseHealthPayload: null,
  collapsedMonths: new Set(),
  seenMonths: new Set(), // months whose default-collapse rule has already been applied
  projectsCollapsed: false,
  chatsCollapsed: false,
  loadedProjects: new Map(), // gizmo_id → true once loaded
  listRenderToken: 0,
  listRequestId: 0,
  listAbortController: null,
  detailAbortController: null,
  currentConversation: null,
  currentMessages: [],
  pendingHighlightSeq: null,
};

// ── DOM refs ──────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const searchEl = $("search");
const resultCount = $("result-count");
const parseHealthEl = $("parse-health");
const parseHealthToggleEl = $("parse-health-toggle");
const artifactCleanToggleEl = $("artifact-clean-toggle");
const artifactCleanModeToggleEl = $("artifact-clean-mode-toggle");
const convList = $("conv-list");
const loadMoreWrap = $("load-more-wrap");
const loadMoreBtn = $("load-more");
const emptyState = $("empty-state");
const thread = $("thread");
const threadTitle = $("thread-title");
const threadMeta = $("thread-meta");
const messagesEl = $("messages");
const galleryPanel = $("gallery");
const galleryGrid = $("gallery-grid");
const projectsList = $("projects-list");
const projectsToggle = $("projects-toggle");
const chatsToggle = $("chats-toggle");
const chatsLabel = $("chats-label");
const filePanel = $("file-panel");
const filePanelTitle = $("file-panel-title");
const filePanelClose = $("file-panel-close");
const filePanelContent = $("file-panel-content");
const newWindowBtn = $("new-window-btn");
const exportMdBtn = $("export-md-btn");
const sidebarEl = $("sidebar");
const sidebarResizeHandle = $("sidebar-resize-handle");
const sidebarCollapseBtn = $("sidebar-collapse-btn");
const sidebarShowBtn = $("sidebar-show-btn");

function stripExportArtifacts(text) {
  return (
    String(text)
      // Private-use citation group: \ue200 ... \ue201
      .replace(/\ue200[\s\S]*?\ue201/g, "")
      // Orphaned citation separators and common export glyph artifacts (e.g.   )
      .replace(/[\ue200-\ue206\uf0fc]/g, "")
      // Legacy bracket citation blocks
      .replace(/\u3010[^\u3011]*\u3011/g, "")
  );
}

// ── Citation / artifact stripping ────────────────────────────────────────────
// ChatGPT embeds inline citation markers that its UI renders as numbered
// superscripts but are meaningless noise in raw text.
function sanitize(text) {
  return (
    (state.cleanArtifacts ? stripExportArtifacts(text) : String(text))
      // Clean up any double spaces left behind
      .replace(/  +/g, " ")
      .replace(/ ([.,;!?])/g, "$1")
  );
}

// ── ChatGPT assistant avatar (SVG) ───────────────────────────────────────────
const CHATGPT_ICON_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9 6.065 6.065 0 0 0-4.49-2.001 6.048 6.048 0 0 0-5.775 4.196 6.048 6.048 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .511 4.911 6.051 6.051 0 0 0 6.515 2.9 5.985 5.985 0 0 0 4.49 2 6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.087zm-9.022 12.608a4.476 4.476 0 0 1-2.876-1.041l.142-.08 4.778-2.758a.776.776 0 0 0 .393-.681v-6.737l2.02 1.169a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.495 4.493zM2.662 19.701a4.471 4.471 0 0 1-.535-3.014l.142.085 4.783 2.758a.775.775 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.499 4.499 0 0 1-7.078-.25zM1.799 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.767.767 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.787A4.504 4.504 0 0 1 1.8 7.896zm16.597 3.856-5.815-3.355 2.02-1.168a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.43-.695zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.074a4.5 4.5 0 0 1 7.376-3.454l-.142.08L8.174 5.46a.775.775 0 0 0-.393.68zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/></svg>`;

// ── Markdown renderer ─────────────────────────────────────────────────────────
// Lightweight renderer — no external deps, works offline.

const md = (() => {
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // Inline formatting applied after HTML-escaping the raw text
  function inline(raw) {
    let s = esc(raw);
    // Double backtick before single to handle ``code``
    s = s.replace(/``([^`\n]+?)``/g, (_, c) => `<code>${c}</code>`);
    s = s.replace(/`([^`\n]+?)`/g, (_, c) => `<code>${c}</code>`);
    s = s.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__(.+?)__/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*\n]+?)\*/g, "<em>$1</em>");
    // Only trigger _italic_ at non-word boundaries to avoid mangling variable_names
    s = s.replace(/(?<!\w)_([^_\n]+?)_(?!\w)/g, "<em>$1</em>");
    s = s.replace(/~~(.+?)~~/g, "<del>$1</del>");
    s = s.replace(
      /!\[([^\]]*)\]\(([^)]+)\)/g,
      (_, alt, src) => `<img src="${src}" alt="${esc(alt)}">`,
    );
    s = s.replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      (_, text, href) =>
        `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`,
    );
    return s;
  }

  // ── Nested list parser ──────────────────────────────────────────────────────
  // Returns [htmlString, nextLineIndex]. Handles arbitrary nesting depth,
  // task-list checkboxes, and mixed ordered/unordered sub-lists.
  function parseListItems(lines, startIdx) {
    const baseIndent = lines[startIdx].search(/\S/);
    const items = [];
    let i = startIdx;

    while (i < lines.length) {
      const raw = lines[i];
      if (!raw.trim()) {
        i++;
        continue;
      } // skip blank lines within a list

      const indent = raw.search(/\S/);
      if (indent < baseIndent) break; // de-dented past our level → stop
      if (indent > baseIndent) {
        i++;
        continue;
      } // deeper line already consumed

      const ulM = raw.match(/^[ \t]*[*\-+] (.*)/);
      const olM = raw.match(/^[ \t]*\d+[.)]\s+(.*)/);
      if (!ulM && !olM) break; // not a list item at this indent → stop

      let content = (ulM || olM)[1];

      // Task-list checkbox
      let prefix = "";
      const tm = content.match(/^\[([ xX])\] (.*)/);
      if (tm) {
        const checked = tm[1].toLowerCase() === "x";
        prefix = `<input type="checkbox" disabled${checked ? " checked" : ""}> `;
        content = tm[2];
      }

      i++;

      // Continuation lines: markdown list items can carry body text on
      // following indented lines (common in ChatGPT exports after a label colon).
      const continuation = [];
      while (i < lines.length) {
        const nextRaw = lines[i];
        if (!nextRaw.trim()) {
          i++;
          continue;
        }

        const nextIndent = nextRaw.search(/\S/);
        if (nextIndent <= baseIndent) break;

        const isListLike =
          /^[ \t]*[*\-+] /.test(nextRaw) || /^[ \t]*\d+[.)]\s/.test(nextRaw);
        if (isListLike) break;

        continuation.push(nextRaw.trim());
        i++;
      }

      // Look ahead: if next non-empty line is a deeper list item, recurse
      let subHtml = "";
      if (i < lines.length && lines[i].trim()) {
        const nextIndent = lines[i].search(/\S/);
        const isNestedList =
          /^[ \t]*[*\-+] /.test(lines[i]) || /^[ \t]*\d+[.)]\s/.test(lines[i]);
        if (isNestedList && nextIndent > baseIndent) {
          const isSubOl = /^[ \t]*\d+[.)]\s/.test(lines[i]);
          const [subItems, newI] = parseListItems(lines, i);
          subHtml = `<${isSubOl ? "ol" : "ul"}>${subItems}</${isSubOl ? "ol" : "ul"}>`;
          i = newI;
        }
      }

      const bodyParts = [inline(content)];
      if (continuation.length) {
        bodyParts.push(continuation.map((ln) => inline(ln)).join("<br>"));
      }

      items.push(`<li>${prefix}${bodyParts.join("<br>")}${subHtml}</li>`);
    }

    return [items.join(""), i];
  }

  function processBlock(src) {
    if (!src.trim()) return "";
    const html = [];
    const lines = src.split("\n");
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (!line.trim()) {
        html.push("");
        i++;
        continue;
      }

      // ATX heading
      const hm = line.match(/^(#{1,6})\s+(.*)/);
      if (hm) {
        html.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^[-*_]{3,}\s*$/.test(line)) {
        html.push("<hr>");
        i++;
        continue;
      }

      // Blockquote (with or without space after >)
      if (/^> ?/.test(line)) {
        const lines2 = [];
        while (i < lines.length && /^> ?/.test(lines[i])) {
          lines2.push(inline(lines[i].replace(/^> ?/, "")));
          i++;
        }
        html.push(`<blockquote><p>${lines2.join("<br>")}</p></blockquote>`);
        continue;
      }

      // Unordered list
      if (/^[*\-+] /.test(line)) {
        const [items, newI] = parseListItems(lines, i);
        html.push(`<ul>${items}</ul>`);
        i = newI;
        continue;
      }

      // Ordered list — preserve start number for lists that begin at non-1
      if (/^\d+[.)]\s/.test(line)) {
        const startNum = parseInt(line.match(/^(\d+)/)[1], 10);
        const [items, newI] = parseListItems(lines, i);
        const startAttr = startNum !== 1 ? ` start="${startNum}"` : "";
        html.push(`<ol${startAttr}>${items}</ol>`);
        i = newI;
        continue;
      }

      // GFM table: header row followed by separator row (| :--- | --- | ---: |)
      if (
        line.startsWith("|") &&
        i + 1 < lines.length &&
        /^\|[\s\-:|]+\|/.test(lines[i + 1])
      ) {
        const parseCells = (ln) => {
          const parts = ln.split("|");
          if (parts[0].trim() === "") parts.shift();
          if (parts.length && parts[parts.length - 1].trim() === "")
            parts.pop();
          return parts.map((c) => c.trim());
        };
        const headers = parseCells(line);
        i++; // skip to separator
        const aligns = parseCells(lines[i]).map((s) => {
          if (s.startsWith(":") && s.endsWith(":")) return "center";
          if (s.endsWith(":")) return "right";
          return "left";
        });
        i++; // skip to first data row
        const rows = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          lines[i].startsWith("|")
        ) {
          rows.push(parseCells(lines[i]));
          i++;
        }
        const thCells = headers
          .map(
            (h, j) =>
              `<th style="text-align:${aligns[j] || "left"}">${inline(h)}</th>`,
          )
          .join("");
        const bodyRows = rows
          .map(
            (r) =>
              `<tr>${r.map((c, j) => `<td style="text-align:${aligns[j] || "left"}">${inline(c)}</td>`).join("")}</tr>`,
          )
          .join("");
        html.push(
          `<table><thead><tr>${thCells}</tr></thead><tbody>${bodyRows}</tbody></table>`,
        );
        continue;
      }

      // Paragraph — collect consecutive "normal" lines
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].startsWith("|") &&
        !/^[*\-+] /.test(lines[i]) &&
        !/^\d+[.)]\s/.test(lines[i]) &&
        !/^#{1,6}\s/.test(lines[i]) &&
        !/^> ?/.test(lines[i]) &&
        !/^[-*_]{3,}\s*$/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      if (para.length) {
        // If the paragraph contains box-drawing or 2+ arrow/diagram chars,
        // render as <pre> (monospace) to preserve alignment.
        const combined = para.join("\n");
        const isPreformatted =
          /[─━│┃┄┅┆┇┈┉┊┋┌┍┎┏┐┑┒┓└┕┖┗┘┙┚┛├┝┞┟┠┡┢┣┤┥┦┧┨┩┪┫┬┭┮┯┰┱┲┳┴┵┶┷┸┹┺┻┼┽┾┿╀╁╂╃╄╅╆╇╈╉╊╋╌╍╎╏═║╒╓╔╕╖╗╘╙╚╛╜╝╞╟╠╡╢╣╤╥╦╧╨╩╪╫╬]/.test(
            combined,
          ) ||
          // Only treat as diagram if arrows have whitespace around them (diagram style)
          // e.g. "A → B" matches but "愿景→目标" (prose) does not
          (combined.match(/(?:^|[ \t])[←→↑↓↔↕⇐⇒⇑⇓⇔⇕⟵⟶⟷](?=[ \t]|$)/gm) || [])
            .length >= 2;
        if (isPreformatted) {
          html.push(`<pre class="plaintext">${esc(combined)}</pre>`);
        } else {
          html.push(`<p>${para.map((l) => inline(l)).join("<br>")}</p>`);
        }
      } else {
        // Fallback: line matched no block rule (e.g. orphan | line from a
        // multiline table cell). Render as text and advance to prevent an
        // infinite loop.
        html.push(`<p>${inline(lines[i])}</p>`);
        i++;
      }
    }
    return html.join("\n");
  }

  // Protect math from markdown mangling (applied per text segment, not code)
  function protectMath(text, protect) {
    return (
      text
        // Bare LaTeX environments: \begin{align}...\end{align} etc.
        .replace(/\\begin\{([^}]+)\}[\s\S]*?\\end\{\1\}/g, (raw) =>
          protect(raw),
        )
        // Display math: $$ and \[
        .replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => protect(`$$${m}$$`))
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => protect(`\\[${m}\\]`))
        // Inline math: \( and single $
        .replace(/\\\([\s\S]*?\\\)/g, (raw) => protect(raw))
        .replace(/(?<![\\$])\$([^$\n]+?)\$(?!\$)/g, (_, m) => protect(`$${m}$`))
    );
  }

  return function render(src) {
    if (!src) return "";

    // Stash for math placeholders — restored after markdown processing
    const stash = [];
    const protect = (raw) => {
      stash.push(raw);
      return `\x02${stash.length - 1}\x03`;
    };

    const out = [];
    const FENCE = /```(\w*)\n?([\s\S]*?)```/g;
    let last = 0,
      m;

    // Extract code fences FIRST so math inside code is never stashed
    while ((m = FENCE.exec(src)) !== null) {
      out.push(processBlock(protectMath(src.slice(last, m.index), protect)));
      const lang = m[1].trim();
      const code = m[2].trimEnd();
      out.push(
        `<pre${lang ? ` data-lang="${esc(lang)}"` : ""}><code>${esc(code)}</code></pre>`,
      );
      last = m.index + m[0].length;
    }
    out.push(processBlock(protectMath(src.slice(last), protect)));

    // Restore math placeholders — KaTeX will render them via renderMathInElement
    return out.join("\n").replace(/\x02(\d+)\x03/g, (_, i) => stash[+i]);
  };
})();

// ── Utilities ─────────────────────────────────────────────────────────────────

function escHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "absolute";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  }
}

function flashButtonState(btn, okText = "已复制", duration = 1200) {
  if (!btn) return;
  const old = btn.textContent;
  btn.textContent = okText;
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = old;
    btn.disabled = false;
  }, duration);
}

function threadSkeletonHtml() {
  return `
    <div class="thread-skeleton" aria-hidden="true">
      <div class="skeleton-line w-28"></div>
      <div class="skeleton-line w-92"></div>
      <div class="skeleton-line w-64"></div>
      <div class="skeleton-gap"></div>
      <div class="skeleton-line w-18"></div>
      <div class="skeleton-line w-84"></div>
      <div class="skeleton-line w-74"></div>
      <div class="skeleton-line w-56"></div>
    </div>
  `;
}

function conversationListSkeletonHtml(items = 7) {
  return `<div class="conv-skeleton-list" aria-hidden="true">${Array.from(
    { length: items },
    () => `
      <div class="conv-skeleton-item">
        <div class="skeleton-line w-68"></div>
        <div class="skeleton-line w-92"></div>
        <div class="skeleton-line w-44"></div>
      </div>
    `,
  ).join("")}</div>`;
}

function enrichRenderedMessageBody(bodyEl) {
  // Add copy button to every fenced code block, aligned like ChatGPT's utility controls.
  bodyEl.querySelectorAll("pre").forEach((pre) => {
    if (
      pre.classList.contains("plaintext") ||
      pre.querySelector(".code-copy-btn")
    )
      return;
    pre.classList.add("code-block");

    const code = pre.querySelector("code");
    const codeText = code ? code.textContent || "" : pre.textContent || "";

    const toolbar = document.createElement("div");
    toolbar.className = "code-toolbar";

    const spacer = document.createElement("div");
    spacer.className = "code-toolbar-spacer";
    toolbar.appendChild(spacer);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "code-copy-btn";
    copyBtn.textContent = "复制代码";
    copyBtn.addEventListener("click", async () => {
      const ok = await copyText(codeText);
      flashButtonState(copyBtn, ok ? "已复制" : "失败", 1000);
    });
    toolbar.appendChild(copyBtn);

    pre.insertBefore(toolbar, pre.firstChild);
  });
}

// Safe snippet: escape all HTML, then restore only <mark> tags used for search highlighting.
function safeSnippet(s) {
  const normalized = state.cleanArtifacts ? stripExportArtifacts(s) : String(s);
  return escHtml(normalized)
    .replace(/&lt;mark&gt;/g, "<mark>")
    .replace(/&lt;\/mark&gt;/g, "</mark>");
}

function compactSnippet(raw, query) {
  const s = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";

  if (!query) {
    return s.length > 120 ? `${s.slice(0, 120)}…` : s;
  }

  const max = 190;
  if (s.length <= max) return s;
  const markerIdx = s.indexOf("<mark>");
  if (markerIdx < 0) return `${s.slice(0, max)}…`;

  const start = Math.max(0, markerIdx - 70);
  const end = Math.min(s.length, markerIdx + 120);
  return `${start > 0 ? "…" : ""}${s.slice(start, end)}${end < s.length ? "…" : ""}`;
}

function formatDate(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  const diffMs = now - d;
  const diffDays = diffMs / 86_400_000;

  if (diffDays < 1)
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diffDays < 7)
    return d.toLocaleDateString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  if (diffDays < 365)
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatMonthKey(ts) {
  if (!ts) return "unknown";
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(key) {
  if (key === "unknown") return "Unknown";
  const [y, m] = key.split("-");
  const d = new Date(parseInt(y), parseInt(m) - 1, 1);
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "long" });
}

// ── API calls ─────────────────────────────────────────────────────────────────

async function apiConversations(q, offset, gizmoId, limit = 50, signal) {
  const p = new URLSearchParams({ limit, offset });
  if (q) p.set("q", q);
  if (gizmoId) p.set("gizmo_id", gizmoId);
  const r = await fetch(`/api/conversations?${p}`, { signal });
  return r.json();
}

async function apiConversation(id, signal) {
  const r = await fetch(`/api/conversation/${encodeURIComponent(id)}`, {
    signal,
  });
  return r.json();
}

async function apiProjects() {
  const r = await fetch("/api/projects");
  return r.json();
}

async function apiParseReport() {
  const r = await fetch("/api/parse-report");
  return r.json();
}

function getArtifactAudit() {
  return state.parseHealthPayload?.report?.artifact_audit || null;
}

function currentArtifactCleaningEnabled() {
  return state.cleanArtifacts;
}

function setArtifactCleaningEnabled(
  enabled,
  { persist = state.cleanArtifactsMode === "persist" } = {},
) {
  state.cleanArtifacts = enabled;
  if (persist) {
    localStorage.setItem("artifact-cleaning-enabled", enabled ? "1" : "0");
  }
  if (artifactCleanToggleEl) {
    artifactCleanToggleEl.textContent = enabled
      ? "乱码清洗：开"
      : "乱码清洗：关";
  }
  renderParseHealth(state.parseHealthPayload);
}

function setArtifactCleaningMode(mode) {
  state.cleanArtifactsMode = mode;
  localStorage.setItem("artifact-cleaning-mode", mode);
  if (artifactCleanModeToggleEl) {
    artifactCleanModeToggleEl.textContent =
      mode === "persist" ? "清洗偏好：持久" : "清洗偏好：仅本次";
  }
}

function exportArtifactSamples() {
  const audit = getArtifactAudit();
  const samples = audit?.sample_contexts || [];
  if (!samples.length) return;

  const payload = {
    generated_at: new Date().toISOString(),
    cleaning_enabled: currentArtifactCleaningEnabled(),
    audit: {
      messages_with_private_use: audit.messages_with_private_use || 0,
      private_use_char_counts: audit.private_use_char_counts || {},
      sample_contexts: samples,
    },
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "artifact-samples.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderParseHealth(payload) {
  if (!parseHealthEl) return;
  state.parseHealthPayload = payload;

  if (!payload?.exists || !payload.report) {
    parseHealthEl.hidden = true;
    if (parseHealthToggleEl) parseHealthToggleEl.hidden = true;
    if (artifactCleanToggleEl) artifactCleanToggleEl.hidden = true;
    if (artifactCleanModeToggleEl) artifactCleanModeToggleEl.hidden = true;
    parseHealthEl.classList.remove("has-warnings");
    parseHealthEl.innerHTML = "";
    return;
  }

  const report = payload.report;
  const artifactAudit = report.artifact_audit || {};
  const samples = artifactAudit.sample_contexts || [];
  const puaMsgs = Number(artifactAudit.messages_with_private_use || 0);

  if (parseHealthToggleEl) {
    parseHealthToggleEl.hidden = false;
    parseHealthToggleEl.textContent = state.parseHealthVisible
      ? "隐藏解析状态"
      : "显示解析状态";
  }

  if (artifactCleanToggleEl) {
    artifactCleanToggleEl.hidden = false;
    artifactCleanToggleEl.textContent = currentArtifactCleaningEnabled()
      ? "乱码清洗：开"
      : "乱码清洗：关";
  }

  if (artifactCleanModeToggleEl) {
    artifactCleanModeToggleEl.hidden = false;
    artifactCleanModeToggleEl.textContent =
      state.cleanArtifactsMode === "persist"
        ? "清洗偏好：持久"
        : "清洗偏好：仅本次";
  }

  if (!state.parseHealthVisible) {
    parseHealthEl.hidden = true;
    return;
  }

  const skipped = Number(report.skipped_total || 0);
  const indexed = Number(report.indexed_conversations || 0);
  const sourceFormat = String(report.source_format || "unknown");

  const charCounts = Object.entries(artifactAudit.private_use_char_counts || {})
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 4)
    .map(([k, v]) => `${escHtml(k)}:${v}`)
    .join(" ");

  const sampleRows = samples
    .slice(0, 3)
    .map((sample) => {
      const convId = String(sample.conversation_id || "");
      const seq = Number(sample.seq);
      const codepoint = escHtml(String(sample.codepoint || ""));
      const excerpt = escHtml(String(sample.excerpt || ""));
      const canJump = convId && Number.isFinite(seq);
      return `<div class="parse-health-row-sample">
        <div class="parse-health-sample-line">
          <span>${codepoint}${Number.isFinite(seq) ? ` · #${seq}` : ""}</span>
          ${canJump ? `<button type="button" class="parse-health-jump-btn" data-conv-id="${escHtml(convId)}" data-seq="${seq}">定位</button>` : ""}
        </div>
        <div class="parse-health-sample-excerpt">${excerpt}</div>
      </div>`;
    })
    .join("");

  parseHealthEl.hidden = false;
  parseHealthEl.classList.toggle("has-warnings", skipped > 0);
  parseHealthEl.innerHTML = `
    <div class="parse-health-title">解析健康</div>
    <div class="parse-health-row"><span>已索引</span><span>${indexed}</span></div>
    <div class="parse-health-row"><span>已跳过</span><span>${skipped}</span></div>
    <div class="parse-health-row"><span>来源格式</span><span>${escHtml(sourceFormat)}</span></div>
    ${puaMsgs > 0 ? `<div class="parse-health-row"><span>异常字符命中消息</span><span>${puaMsgs}</span></div>` : ""}
    ${charCounts ? `<div class="parse-health-row"><span>异常字符Top</span><span>${charCounts}</span></div>` : ""}
    ${sampleRows}
    ${samples.length ? `<div class="parse-health-actions"><button type="button" class="parse-health-action-btn" id="artifact-samples-export">导出样本</button></div>` : ""}
  `;

  const exportBtn = document.getElementById("artifact-samples-export");
  if (exportBtn) {
    exportBtn.addEventListener("click", exportArtifactSamples);
  }

  parseHealthEl.querySelectorAll(".parse-health-jump-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const convId = btn.getAttribute("data-conv-id") || "";
      const seq = Number(btn.getAttribute("data-seq"));
      if (!convId || !Number.isFinite(seq)) return;
      jumpToArtifactSample(convId, seq);
    });
  });
}

function highlightMessageBySeq(seq) {
  const target = messagesEl.querySelector(`.message[data-seq="${seq}"]`);
  if (!target) return false;
  target.classList.add("message-highlight");
  target.scrollIntoView({ block: "center", behavior: "smooth" });
  setTimeout(() => {
    target.classList.remove("message-highlight");
  }, 2200);
  return true;
}

async function jumpToArtifactSample(conversationId, seq) {
  state.pendingHighlightSeq = seq;
  if (state.activeId === conversationId) {
    highlightMessageBySeq(seq);
    return;
  }
  await openConversation(conversationId, null);
}

function setParseHealthVisible(visible) {
  state.parseHealthVisible = visible;
  localStorage.setItem("parse-health-visible", visible ? "1" : "0");
  renderParseHealth(state.parseHealthPayload);
}

if (parseHealthToggleEl) {
  parseHealthToggleEl.addEventListener("click", () => {
    setParseHealthVisible(!state.parseHealthVisible);
  });
}

if (artifactCleanToggleEl) {
  artifactCleanToggleEl.addEventListener("click", () => {
    const next = !currentArtifactCleaningEnabled();
    setArtifactCleaningEnabled(next, {
      persist: state.cleanArtifactsMode === "persist",
    });
  });
}

if (artifactCleanModeToggleEl) {
  artifactCleanModeToggleEl.addEventListener("click", () => {
    const nextMode =
      state.cleanArtifactsMode === "persist" ? "session" : "persist";
    setArtifactCleaningMode(nextMode);
    if (nextMode === "session") {
      localStorage.removeItem("artifact-cleaning-enabled");
    }
  });
}

setArtifactCleaningMode(state.cleanArtifactsMode);

// ── Projects sidebar ──────────────────────────────────────────────────────────

async function loadProjects() {
  const data = await apiProjects();
  const projects = data.projects || [];

  if (!projects.length) {
    projectsToggle.style.display = "none";
    projectsList.style.display = "none";
    return;
  }

  projectsList.innerHTML = "";
  for (const p of projects) {
    const wrapper = document.createElement("div");
    wrapper.className = "project-group";

    const header = document.createElement("div");
    header.className = "project-item";
    header.dataset.gizmoId = p.gizmo_id;
    header.setAttribute("aria-expanded", "false");
    header.innerHTML = `
      <svg class="project-toggle-arrow" viewBox="0 0 10 6" fill="none" aria-hidden="true">
        <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <svg class="project-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M1 4.5A1.5 1.5 0 0 1 2.5 3h3.379a1.5 1.5 0 0 1 1.06.44l.622.621A1.5 1.5 0 0 0 8.62 4.5H13.5A1.5 1.5 0 0 1 15 6v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12V4.5z" stroke="currentColor" stroke-width="1.2" fill="none"/>
      </svg>
      <span class="project-name">${escHtml(p.name)}</span>
      <span class="project-count">${p.count}</span>`;

    const sublist = document.createElement("div");
    sublist.className = "project-sublist";
    sublist.hidden = true;

    header.addEventListener("click", () =>
      toggleProjectExpand(p.gizmo_id, header, sublist),
    );

    wrapper.appendChild(header);
    wrapper.appendChild(sublist);
    projectsList.appendChild(wrapper);
  }
}

async function toggleProjectExpand(gizmoId, headerEl, sublistEl) {
  const isExpanded = headerEl.getAttribute("aria-expanded") === "true";

  if (isExpanded) {
    headerEl.setAttribute("aria-expanded", "false");
    headerEl.querySelector(".project-toggle-arrow").style.transform =
      "rotate(-90deg)";
    sublistEl.hidden = true;
  } else {
    headerEl.setAttribute("aria-expanded", "true");
    headerEl.querySelector(".project-toggle-arrow").style.transform = "";
    sublistEl.hidden = false;

    // Lazy-load project conversations the first time
    if (!state.loadedProjects.has(gizmoId)) {
      sublistEl.innerHTML = '<div class="loading-small">Loading…</div>';
      try {
        const data = await apiConversations("", 0, gizmoId, 200);
        state.loadedProjects.set(gizmoId, true);
        sublistEl.innerHTML = "";
        for (const c of data.conversations || []) {
          sublistEl.appendChild(buildProjectConvItemEl(c));
        }
      } catch (e) {
        sublistEl.innerHTML =
          '<div class="loading-small">Failed to load.</div>';
      }
    }
  }
}

function buildProjectConvItemEl(c) {
  const el = document.createElement("div");
  el.className =
    "project-conv-item" + (c.id === state.activeId ? " active" : "");
  el.dataset.id = c.id;
  el.innerHTML = `
    <div class="conv-title">${escHtml(c.title)}</div>
    <div class="conv-footer">
      <span>${formatDate(c.update_time || c.create_time)}</span>
      <span>${c.message_count} msg${c.message_count !== 1 ? "s" : ""}</span>
    </div>`;
  el.addEventListener("click", () => openConversation(c.id, el));
  return el;
}

// ── Grouped conversation list ─────────────────────────────────────────────────

function groupByMonth(convs) {
  const groups = new Map();
  for (const c of convs) {
    const key = formatMonthKey(c.update_time || c.create_time);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  // Sort keys descending (newest first)
  return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function buildConvItemEl(c) {
  const el = document.createElement("div");
  el.className = "conv-item" + (c.id === state.activeId ? " active" : "");
  el.dataset.id = c.id;

  const snippet = compactSnippet((c.snippet || "").trim(), state.q);
  el.innerHTML = `
    <div class="conv-title">${escHtml(c.title)}</div>
    ${snippet ? `<div class="conv-snippet">${safeSnippet(snippet)}</div>` : ""}
    <div class="conv-footer">
      <span>${formatDate(c.update_time || c.create_time)}</span>
      <span>${c.message_count} msg${c.message_count !== 1 ? "s" : ""}</span>
    </div>`;
  el.addEventListener("click", () => openConversation(c.id, el));
  return el;
}

function renderGroupedList(convs) {
  convList.innerHTML = "";
  if (!convs.length) {
    convList.innerHTML =
      '<div class="no-results">No conversations found.</div>';
    return;
  }

  const groups = groupByMonth(convs);
  const allKeys = groups.map(([k]) => k);
  // Default: expand the 3 most recent months; collapse older ones.
  // Only apply once per month key (tracked in seenMonths) so that a user
  // who manually expands an older month won't have it re-collapsed on Load More.
  allKeys.forEach((key, idx) => {
    if (!state.seenMonths.has(key)) {
      state.seenMonths.add(key);
      if (idx >= 3) {
        state.collapsedMonths.add(key);
      }
    }
  });

  const renderToken = ++state.listRenderToken;
  let idx = 0;

  const renderChunk = () => {
    if (renderToken !== state.listRenderToken) return;
    const fragment = document.createDocumentFragment();
    const end = Math.min(idx + 4, groups.length);

    for (; idx < end; idx++) {
      const [key, group] = groups[idx];
      const collapsed = state.collapsedMonths.has(key);

      const groupEl = document.createElement("div");
      groupEl.className = "month-group";
      groupEl.dataset.monthKey = key;

      const headerEl = document.createElement("div");
      headerEl.className = "month-header";
      headerEl.setAttribute("aria-expanded", String(!collapsed));
      headerEl.innerHTML = `
      <svg class="toggle-arrow" viewBox="0 0 10 6" fill="none" aria-hidden="true">
        <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>${escHtml(formatMonthLabel(key))}</span>
      <span class="month-count">${group.length}</span>`;
      if (collapsed) {
        headerEl.querySelector(".toggle-arrow").style.transform =
          "rotate(-90deg)";
      }

      const itemsEl = document.createElement("div");
      itemsEl.className = "month-items" + (collapsed ? " collapsed" : "");

      for (const c of group) {
        itemsEl.appendChild(buildConvItemEl(c));
      }

      headerEl.addEventListener("click", () => {
        const isCollapsed = state.collapsedMonths.has(key);
        if (isCollapsed) {
          state.collapsedMonths.delete(key);
          itemsEl.classList.remove("collapsed");
          headerEl.setAttribute("aria-expanded", "true");
          headerEl.querySelector(".toggle-arrow").style.transform = "";
        } else {
          state.collapsedMonths.add(key);
          itemsEl.classList.add("collapsed");
          headerEl.setAttribute("aria-expanded", "false");
          headerEl.querySelector(".toggle-arrow").style.transform =
            "rotate(-90deg)";
        }
      });

      groupEl.appendChild(headerEl);
      groupEl.appendChild(itemsEl);
      fragment.appendChild(groupEl);
    }

    convList.appendChild(fragment);
    if (idx < groups.length) {
      requestAnimationFrame(renderChunk);
    }
  };

  renderChunk();
}

// ── Load / refresh conversation list ─────────────────────────────────────────

async function loadConversations(append = false) {
  if (state.loading) return;
  state.loading = true;
  const requestId = ++state.listRequestId;

  if (state.listAbortController) {
    state.listAbortController.abort();
  }
  state.listAbortController = new AbortController();

  if (!append) {
    convList.innerHTML = conversationListSkeletonHtml();
    state.offset = 0;
    state.allConvs = [];
    // Reset month-collapse state so search results / fresh loads aren't hidden
    state.collapsedMonths.clear();
    state.seenMonths.clear();
  }

  try {
    const data = await apiConversations(
      state.q,
      state.offset,
      "",
      50,
      state.listAbortController.signal,
    );

    if (requestId !== state.listRequestId) return;
    state.total = data.total;
    state.offset += (data.conversations || []).length;

    const newConvs = data.conversations || [];
    state.allConvs = append ? [...state.allConvs, ...newConvs] : newConvs;

    if (!state.allConvs.length) {
      convList.innerHTML =
        '<div class="no-results">No conversations found.</div>';
    } else {
      renderGroupedList(state.allConvs);
    }

    const n = state.total.toLocaleString();
    resultCount.textContent = state.q
      ? `${n} result${state.total !== 1 ? "s" : ""}`
      : `${n} conversation${state.total !== 1 ? "s" : ""}`;

    loadMoreWrap.hidden = state.offset >= state.total;
  } catch (e) {
    if (e && e.name === "AbortError") return;
    convList.innerHTML =
      '<div class="no-results">Failed to load conversations. Please try again.</div>';
  } finally {
    if (requestId === state.listRequestId) {
      state.loading = false;
    }
  }
}

// ── Open a conversation ───────────────────────────────────────────────────────

async function openConversation(id, clickedEl) {
  if (state.detailAbortController) {
    state.detailAbortController.abort();
  }
  state.detailAbortController = new AbortController();

  // Update sidebar selection (both regular and project conv items)
  document
    .querySelectorAll(".conv-item.active, .project-conv-item.active")
    .forEach((el) => el.classList.remove("active"));
  if (clickedEl) clickedEl.classList.add("active");
  state.activeId = id;

  // Update URL hash for multi-window / bookmarking
  history.replaceState(null, "", "#" + id);

  // Show thread panel, clear previous content
  emptyState.hidden = true;
  galleryPanel.hidden = true;
  thread.hidden = false;
  messagesEl.innerHTML = threadSkeletonHtml();
  threadTitle.textContent = "";
  threadMeta.textContent = "";

  let data;
  try {
    data = await apiConversation(id, state.detailAbortController.signal);
  } catch (e) {
    if (e && e.name === "AbortError") return;
    messagesEl.innerHTML =
      '<div class="no-results">Failed to load conversation. Please try again.</div>';
    return;
  }
  if (data.error) {
    messagesEl.innerHTML = `<div class="no-results">Error: ${escHtml(data.error)}</div>`;
    return;
  }

  const { conversation: conv, messages } = data;
  state.currentConversation = conv;
  state.currentMessages = messages || [];

  threadTitle.textContent = conv.title;
  const ts = formatDate(conv.update_time || conv.create_time);
  threadMeta.textContent = `${ts} · ${conv.message_count} messages`;

  messagesEl.innerHTML = "";
  for (const msg of messages) {
    const div = document.createElement("div");
    div.className = `message ${msg.role}`;
    div.dataset.seq = String(msg.seq ?? "");

    const label =
      msg.role === "user"
        ? "You"
        : msg.role === "assistant"
          ? "ChatGPT"
          : msg.role;

    const bodyEl = document.createElement("div");
    bodyEl.className = "message-body";
    bodyEl.innerHTML = md(sanitize(msg.content));
    enrichRenderedMessageBody(bodyEl);

    // Make inline images clickable to open in file panel
    bodyEl.querySelectorAll("img").forEach((img) => {
      img.addEventListener("click", () => {
        const title = img.alt || "Image";
        openFilePanel(img.src, title);
      });
    });

    // Render math with KaTeX if available
    if (typeof renderMathInElement === "function") {
      renderMathInElement(bodyEl, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "\\[", right: "\\]", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
        ],
        throwOnError: false,
      });
    }

    const innerEl = document.createElement("div");
    innerEl.className = "message-inner";

    if (msg.role === "assistant") {
      const avatarEl = document.createElement("div");
      avatarEl.className = "message-avatar";
      avatarEl.innerHTML = CHATGPT_ICON_SVG;
      div.appendChild(avatarEl);

      const roleEl = document.createElement("div");
      roleEl.className = "message-role";
      roleEl.textContent = "ChatGPT";
      innerEl.appendChild(roleEl);
      innerEl.appendChild(bodyEl);
    } else if (msg.role === "user") {
      innerEl.appendChild(bodyEl);
    } else {
      const roleEl = document.createElement("div");
      roleEl.className = "message-role";
      roleEl.textContent = label;
      innerEl.appendChild(roleEl);
      innerEl.appendChild(bodyEl);
    }

    // Message-level utility actions (copy), subtle and only shown on hover.
    const actionsEl = document.createElement("div");
    actionsEl.className = "message-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "message-action-btn";
    copyBtn.textContent = "复制消息";
    copyBtn.addEventListener("click", async () => {
      const ok = await copyText(bodyEl.innerText.trim());
      flashButtonState(copyBtn, ok ? "已复制" : "失败", 1000);
    });
    actionsEl.appendChild(copyBtn);

    if (msg.role === "assistant") {
      const copyReplyBtn = document.createElement("button");
      copyReplyBtn.type = "button";
      copyReplyBtn.className = "message-action-btn";
      copyReplyBtn.textContent = "复制回复";
      copyReplyBtn.addEventListener("click", async () => {
        const ok = await copyText(String(msg.content || ""));
        flashButtonState(copyReplyBtn, ok ? "已复制" : "失败", 1000);
      });
      actionsEl.appendChild(copyReplyBtn);
    }

    const copyToHereBtn = document.createElement("button");
    copyToHereBtn.type = "button";
    copyToHereBtn.className = "message-action-btn";
    copyToHereBtn.textContent = "复制到此";
    copyToHereBtn.addEventListener("click", async () => {
      const index = messages.findIndex((m) => m.seq === msg.seq);
      const payload = buildConversationPlainText(conv, messages, index);
      const ok = await copyText(payload);
      flashButtonState(copyToHereBtn, ok ? "已复制" : "失败", 1000);
    });
    actionsEl.appendChild(copyToHereBtn);

    innerEl.appendChild(actionsEl);

    div.appendChild(innerEl);
    messagesEl.appendChild(div);
  }

  if (state.pendingHighlightSeq != null) {
    const seq = state.pendingHighlightSeq;
    state.pendingHighlightSeq = null;
    if (!highlightMessageBySeq(seq)) {
      messagesEl.scrollTop = 0;
    }
  } else {
    messagesEl.scrollTop = 0;
  }
}

function formatDateTimeFull(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMessageRole(role) {
  if (role === "assistant") return "ChatGPT";
  if (role === "user") return "You";
  return role || "unknown";
}

function buildConversationPlainText(
  conv,
  messages,
  uptoIndex = messages.length - 1,
) {
  const lines = [];
  lines.push(conv?.title || "Untitled");
  lines.push("");
  const safeIndex = Math.max(-1, Math.min(uptoIndex, messages.length - 1));
  for (let i = 0; i <= safeIndex; i++) {
    const m = messages[i];
    lines.push(`## ${formatMessageRole(m.role)}`);
    if (m.create_time) lines.push(`[${formatDateTimeFull(m.create_time)}]`);
    lines.push(String(m.content || ""));
    lines.push("");
  }
  return lines.join("\n");
}

function exportCurrentConversationMarkdown() {
  if (!state.currentConversation || !state.currentMessages.length) return;
  const conv = state.currentConversation;
  const messages = state.currentMessages;
  const lines = [];
  lines.push(`# ${conv.title || "Untitled"}`);
  lines.push("");
  if (conv.create_time)
    lines.push(`**Created:** ${formatDateTimeFull(conv.create_time)}`);
  if (conv.update_time)
    lines.push(`**Last Updated:** ${formatDateTimeFull(conv.update_time)}`);
  lines.push("");
  lines.push("---");
  lines.push("");
  for (const m of messages) {
    lines.push(`## ${formatMessageRole(m.role)}`);
    lines.push("");
    lines.push(String(m.content || ""));
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  const blob = new Blob([lines.join("\n")], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeTitle = (conv.title || "conversation")
    .replace(/[\\/:*?"<>|]/g, "")
    .slice(0, 60);
  a.href = url;
  a.download = `${safeTitle || "conversation"}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ── File preview panel ────────────────────────────────────────────────────────

function openFilePanel(src, title) {
  filePanelTitle.textContent = title || "Preview";
  filePanelContent.innerHTML = "";

  const img = document.createElement("img");
  img.src = src;
  img.alt = title || "Image";
  filePanelContent.appendChild(img);

  const link = document.createElement("a");
  link.href = src;
  link.download = title || "image";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "file-panel-download";
  link.textContent = "↓ Download";
  filePanelContent.appendChild(link);

  filePanel.hidden = false;
}

function closeFilePanel() {
  filePanel.hidden = true;
  filePanelContent.innerHTML = "";
}

filePanelClose.addEventListener("click", closeFilePanel);

// Close on Escape
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !filePanel.hidden) {
    closeFilePanel();
  }
});

// ── Multi-window support ──────────────────────────────────────────────────────

function openNewWindow(convId) {
  if (!convId) return;
  const url = window.location.origin + window.location.pathname + "#" + convId;
  window.open(url, "_blank", "width=1100,height=750,menubar=no,toolbar=no");
}

newWindowBtn.addEventListener("click", () => openNewWindow(state.activeId));
if (exportMdBtn) {
  exportMdBtn.addEventListener("click", exportCurrentConversationMarkdown);
}

// ── Sidebar resize ────────────────────────────────────────────────────────────

function initSidebarResize() {
  let startX, startW;

  sidebarResizeHandle.addEventListener("mousedown", (e) => {
    if (sidebarEl.classList.contains("sidebar-collapsed")) return;
    startX = e.clientX;
    startW = sidebarEl.offsetWidth;
    sidebarEl.classList.add("is-resizing");
    sidebarResizeHandle.classList.add("active");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev) => {
      const w = Math.min(Math.max(startW + (ev.clientX - startX), 180), 520);
      sidebarEl.style.width = w + "px";
    };

    const onUp = () => {
      sidebarEl.classList.remove("is-resizing");
      sidebarResizeHandle.classList.remove("active");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      localStorage.setItem("sidebar-w", String(sidebarEl.offsetWidth));
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    e.preventDefault();
  });

  const savedW = localStorage.getItem("sidebar-w");
  if (savedW) sidebarEl.style.width = savedW + "px";
}

// ── Sidebar collapse / show ───────────────────────────────────────────────────

function toggleSidebar(forceCollapse) {
  const shouldCollapse =
    forceCollapse !== undefined
      ? forceCollapse
      : !sidebarEl.classList.contains("sidebar-collapsed");
  sidebarEl.classList.toggle("sidebar-collapsed", shouldCollapse);
  sidebarShowBtn.hidden = !shouldCollapse;
  localStorage.setItem("sidebar-collapsed", shouldCollapse ? "1" : "0");
}

sidebarCollapseBtn.addEventListener("click", () => toggleSidebar());
sidebarShowBtn.addEventListener("click", () => toggleSidebar(false));

// ── Projects & chats section toggles ─────────────────────────────────────────

projectsToggle.addEventListener("click", () => {
  state.projectsCollapsed = !state.projectsCollapsed;
  projectsList.classList.toggle("collapsed", state.projectsCollapsed);
  projectsToggle.setAttribute(
    "aria-expanded",
    String(!state.projectsCollapsed),
  );
});

chatsToggle.addEventListener("click", () => {
  state.chatsCollapsed = !state.chatsCollapsed;
  convList.classList.toggle("collapsed", state.chatsCollapsed);
  chatsToggle.setAttribute("aria-expanded", String(!state.chatsCollapsed));
});

// ── Search (debounced) ────────────────────────────────────────────────────────

let debounceTimer = null;
searchEl.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    state.q = searchEl.value.trim();
    loadConversations(false);
  }, 280);
});

searchEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    searchEl.value = "";
    state.q = "";
    loadConversations(false);
    searchEl.blur();
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    const first = [...convList.querySelectorAll(".conv-item")].find(
      (el) => !el.closest(".month-items.collapsed"),
    );
    if (first) {
      first.click();
      first.scrollIntoView({ block: "nearest" });
    }
  }
});

// ── Load more ─────────────────────────────────────────────────────────────────

loadMoreBtn.addEventListener("click", () => loadConversations(true));

// ── Keyboard navigation ───────────────────────────────────────────────────────

document.addEventListener("keydown", (e) => {
  if (e.target === searchEl) return;

  // Allow "/" to focus search even when file panel is open
  if (e.key === "/") {
    e.preventDefault();
    searchEl.focus();
    searchEl.select();
    return;
  }

  // Block arrow-key navigation while file panel is visible
  if (!filePanel.hidden) return;

  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    // Gather all visible navigable items: expanded project convs + visible chats
    const projectItems = [
      ...projectsList.querySelectorAll(".project-conv-item"),
    ].filter((el) => !el.closest(".project-sublist[hidden]"));
    const chatItems = [...convList.querySelectorAll(".conv-item")].filter(
      (el) => !el.closest(".month-items.collapsed"),
    );
    const items = [...projectItems, ...chatItems];
    const idx = items.findIndex((el) => el.classList.contains("active"));
    const next = e.key === "ArrowDown" ? items[idx + 1] : items[idx - 1];
    if (next) {
      next.click();
      next.scrollIntoView({ block: "nearest" });
    }
  }
});

// ── Gallery ───────────────────────────────────────────────────────────────────

async function openGallery() {
  document
    .querySelectorAll(".conv-item.active, .project-conv-item.active")
    .forEach((el) => el.classList.remove("active"));
  state.activeId = null;
  history.replaceState(null, "", window.location.pathname);

  emptyState.hidden = true;
  thread.hidden = true;
  galleryPanel.hidden = false;

  if (galleryGrid.childElementCount > 0) return;

  galleryGrid.innerHTML = '<div class="loading">Loading…</div>';
  const data = await fetch("/api/gallery").then((r) => r.json());
  galleryGrid.innerHTML = "";

  if (!data.images?.length) {
    galleryGrid.innerHTML =
      '<div class="no-results">No DALL-E images found in source/dalle-generations/</div>';
    return;
  }

  for (const img of data.images) {
    const a = document.createElement("a");
    a.href = img.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = "gallery-thumb";
    a.innerHTML = `<img src="${img.url}" alt="${escHtml(img.filename)}">`;
    galleryGrid.appendChild(a);
  }
}

$("gallery-btn").addEventListener("click", openGallery);

// ── Browser back / forward (popstate) ────────────────────────────────────────

window.addEventListener("popstate", () => {
  const hash = window.location.hash.slice(1);
  if (hash) {
    const el = document.querySelector(`[data-id="${CSS.escape(hash)}"]`);
    openConversation(hash, el || null);
  } else {
    // No hash → restore empty state
    document
      .querySelectorAll(".conv-item.active, .project-conv-item.active")
      .forEach((el) => el.classList.remove("active"));
    state.activeId = null;
    thread.hidden = true;
    galleryPanel.hidden = true;
    emptyState.hidden = false;
  }
});

// ── Init ──────────────────────────────────────────────────────────────────────

async function init() {
  // Restore sidebar state (no transition on initial load)
  initSidebarResize();
  if (localStorage.getItem("sidebar-collapsed") === "1") {
    sidebarEl.style.transition = "none";
    sidebarEl.classList.add("sidebar-collapsed");
    sidebarShowBtn.hidden = false;
    requestAnimationFrame(() => {
      sidebarEl.style.transition = "";
    });
  }

  const parseReportPromise = apiParseReport()
    .then(renderParseHealth)
    .catch(() => {
      if (parseHealthEl) parseHealthEl.hidden = true;
    });

  await Promise.all([
    loadProjects(),
    loadConversations(false),
    parseReportPromise,
  ]);

  // Auto-load conversation from URL hash (multi-window / bookmarks)
  const hash = window.location.hash.slice(1);
  if (hash) {
    // Search full DOM so project-sublist items are also found
    const el = document.querySelector(`[data-id="${CSS.escape(hash)}"]`);
    openConversation(hash, el || null);
  }
}

init();
