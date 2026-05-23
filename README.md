# ChatGPT History Viewer

A local web app to browse, read, and full-text search your exported ChatGPT conversation history.
Faithfully reproduces the ChatGPT interface style — light theme, assistant avatar, user message bubbles, and rich markdown rendering.

**No third-party Python packages required** — Python 3.9+ and the built-in SQLite are all you need.

---

## Quick Start

### 1. Export your ChatGPT data

In ChatGPT → **Settings** → **Data Controls** → **Export data**.
Unzip the archive, then place the contents inside the `source/` directory:

```text
chatgpt-history-viewer/
├── source/
│   ├── conversations.json        ← preferred
│   ├── chat.html                 ← fallback input (jsonData extraction)
│   ├── file-*.png / file-*.jpeg  ← user-uploaded images (optional)
│   └── dalle-generations/        ← DALL-E generated images (optional)
├── app.py
├── build_db.py
├── server.py
└── static/
```

### 2. Run

```bash
python3 app.py
```

On the **first run** `build_db.py` parses `conversations.json` (or `chat.html` fallback) and builds a local
SQLite search index (`history.db`). This takes roughly 20–40 seconds for a large export
(~1 700 conversations). Every subsequent start is instant.

The browser opens automatically at:

```text
http://127.0.0.1:7823
```

Press **Ctrl-C** in the terminal to stop the server.

### 3. Rebuild the index

If you receive a new export or want to start fresh:

```bash
rm history.db && python3 app.py
```

Or run the indexer directly with custom paths:

```bash
python3 build_db.py --source path/to/conversations.json --db history.db
```

Optional artifact controls:

```bash
python3 build_db.py --source source/conversations.json --db history.db --artifact-cleaning on --artifact-audit on
```

- `--artifact-cleaning on|off`: remove known export artifact glyphs in indexed content (default: `on`)
- `--artifact-audit on|off`: record private-use glyph hit stats in `history.parse_report.json` (default: `on`)

---

## Features

| Feature | Detail |
| --- | --- |
| **Full-text search** | Porter-stemmed FTS5 index across all titles and message bodies |
| **Conversation list** | Sorted by most-recently updated; paginated with a "Load more" button |
| **Monthly grouping** | Sidebar groups conversations by month, with collapse/expand per group |
| **Projects sidebar** | Conversations under a ChatGPT Project (gizmo_id) are grouped separately |
| **Rich markdown** | Headers, bold/italic, code fences with language label, inline code, blockquotes, ordered & unordered lists, nested lists, task-list checkboxes, tables, strikethrough, horizontal rules, links, and inline images |
| **LaTeX / math** | Rendered via KaTeX (`$$…$$`, `\[…\]`, `$…$`, `\(…\)`, `\begin{…}…\end{…}`) |
| **Inline images** | User-uploaded images (`file-*` / `file_*` assets) displayed inline in messages |
| **DALL-E Gallery** | Grid view of all images in `source/dalle-generations/` |
| **Keyboard navigation** | `/` — focus search · `↑`/`↓` — move through list · `Esc` — clear search |
| **ChatGPT UI style** | Light theme, green ChatGPT avatar for assistant messages, right-aligned grey bubbles for user messages |
| **Sidebar resize** | Drag the sidebar edge to resize; width is persisted via localStorage |
| **Multi-window** | Open any conversation in a new window via the toolbar button; URL hash is bookmarkable |
| **Fully offline** | Only KaTeX is loaded from a CDN; everything else runs completely locally |

---

## File Overview

| File | Purpose |
| --- | --- |
| `app.py` | Entry point — checks for `source/conversations.json`, builds the index if `history.db` is missing, starts the HTTP server on port **7823**, and opens the browser |
| `build_db.py` | Parses `conversations.json` into SQLite — creates `conversations`, `messages`, and the FTS5 `search_index` tables |
| `server.py` | stdlib `http.server` handler with routing for static files, source asset serving, and the JSON API |
| `static/index.html` | App shell — sidebar, conversation thread panel, and DALL-E gallery panel |
| `static/style.css` | Light ChatGPT-style theme — colours, message bubbles, dark code blocks, responsive layout |
| `static/app.js` | Frontend — markdown renderer, math protection, API calls, keyboard navigation, gallery loader |
| `project_names.json` | Optional manual overrides for project display names (key = gizmo_id, value = display name) |

---

## Database Schema

```sql
conversations (id, title, create_time, update_time, message_count, preview, gizmo_id)
messages      (id, conversation_id, role, content, create_time, seq)
search_index  [fts5] (conversation_id UNINDEXED, title, body)
              tokenize = 'porter unicode61'
```

The index (`history.db`) is a local file and is never uploaded anywhere.

---

## API Endpoints

The server exposes endpoints consumed by the frontend:

```http
GET /api/conversations?q=<query>&limit=50&offset=0&gizmo_id=<id>
    → { total, conversations: [{id, title, create_time, update_time, message_count, snippet}] }

GET /api/conversation/<id>
    → { conversation: {...}, messages: [{role, content, create_time}] }

GET /api/gallery
    → { images: [{filename, url}] }

GET /api/projects
    → { projects: [{gizmo_id, name, count}] }

GET /api/parse-report
    → { exists, report }

GET /source/<file_id>
    → binary image file from the source/ directory
```

After each index build, a parser report is written to `history.parse_report.json`.
It records source format, indexed count, and skip reasons for malformed records.
The report also includes `artifact_audit` (cleaning switch state, private-use hit message count, and char frequency stats).
When artifact hits are detected, the frontend can also show sample contexts and export them as `artifact-samples.json` for review.

---

## Message Content Handling

`build_db.py` understands all content types present in a standard ChatGPT export:

| `content_type` | Handling |
| --- | --- |
| `text` | Displayed as markdown; canvas/document JSON strings are unwrapped |
| `multimodal_text` | Text parts joined; `image_asset_pointer` assets converted to inline `![image](…)` links |
| `code` (tool output) | Silently skipped — tool invocation JSON is not user-facing |
| `thoughts`, `reasoning_recap`, `tether_*`, `user_editable_context` | Silently skipped |
| `system` / `tool` roles | Silently skipped |

Citation markers (`\ue200…\ue201`, `【…】`) are stripped client-side before rendering.

---

## convert.py (root-level)

Run from project root:

```bash
python3 convert.py
```

`convert.py` now lives in the project root and reads from `source/conversations.json` by default.
If that file is missing, it falls back to `source/chat.html` (`jsonData` extraction), and writes output to `source/conversations/`.

---

## Privacy

All data stays on your machine:

- `history.db` is generated locally and listed in `.gitignore`
- `source/conversations.json` and all image assets are listed in `.gitignore`
- Nothing is sent to any server
