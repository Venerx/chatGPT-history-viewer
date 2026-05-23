#!/usr/bin/env python3
"""
Minimal HTTP server for the ChatGPT History Viewer.

Routes
------
GET /                          → static/index.html
GET /static/<file>             → static/<file>
GET /source/<file_id>          → image file from source/ directory
GET /api/conversations         → JSON list (supports ?q=, ?limit=, ?offset=, ?gizmo_id=)
GET /api/conversation/<id>     → JSON conversation + messages
GET /api/gallery               → JSON list of DALL-E generation images
GET /api/projects              → JSON list of projects (grouped by gizmo_id)
GET /api/parse-report          → JSON parser/index build report
"""
import json
import mimetypes
import re
import sqlite3
import urllib.parse
from collections import Counter
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
PROJECT_NAMES_FILE = ROOT / "project_names.json"
MIME = {".html": "text/html", ".js": "application/javascript", ".css": "text/css"}

# ── Source file index ─────────────────────────────────────────────────────────
# Maps file_id (from sediment:// asset pointers) → absolute Path

_SOURCE_INDEX: dict[str, Path] = {}   # file_id → Path
_GALLERY_IMAGES: list[dict]    = []   # DALL-E gallery entries


def _build_source_index(source_dir: Path) -> None:
    _SOURCE_INDEX.clear()
    _GALLERY_IMAGES.clear()

    if not source_dir.exists():
        return

    def _index_dir(d: Path) -> None:
        for f in d.iterdir():
            if not f.is_file() or not f.name.startswith("file"):
                continue
            stem = f.stem
            file_id = stem.split("-sanitized")[0] if "-sanitized" in stem else stem
            _SOURCE_INDEX[file_id] = f

            parts = file_id.split('-')
            if parts[0] == 'file' and len(parts) >= 3:
                _SOURCE_INDEX.setdefault('file-' + parts[1], f)
            elif parts[0].startswith('file_') and len(parts) >= 2:
                _SOURCE_INDEX.setdefault(parts[0], f)

    # User-uploaded images in source/ root
    _index_dir(source_dir)

    # User-uploaded files in user-* subdirectories
    for sub in source_dir.iterdir():
        if sub.is_dir() and sub.name.startswith("user-"):
            _index_dir(sub)

    # DALL-E generations (standalone, not linked via sediment://)
    dalle_dir = source_dir / "dalle-generations"
    if dalle_dir.exists():
        for f in sorted(dalle_dir.iterdir()):
            if f.is_file() and f.suffix in (".webp", ".png", ".jpg", ".jpeg"):
                _GALLERY_IMAGES.append({
                    "filename": f.name,
                    "url":      f"/source/__dalle/{f.name}",
                })
                _SOURCE_INDEX[f"__dalle/{f.name}"] = f

    print(f"Source index: {len(_SOURCE_INDEX)} files, {len(_GALLERY_IMAGES)} gallery images")


# ── DB helpers ────────────────────────────────────────────────────────────────


def open_db(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return conn


def fts_query(q: str) -> str:
    """Wrap each whitespace-separated token in quotes for safe FTS5 MATCH."""
    return " ".join(f'"{w}"' for w in q.split() if w)


# Common programming language / tech keywords that are not project names
_TECH_KEYWORDS = {
    'rust', 'python', 'go', 'golang', 'java', 'javascript', 'typescript',
    'js', 'ts', 'css', 'html', 'net', 'vs', 'api', 'db', 'sql',
    'gpt', 'ai', 'ml', 'llm', 'http', 'tcp', 'io', 'os', 'ui', 'ux',
}


def _derive_project_name(titles: list[str], gizmo_id: str) -> str:
    """Derive a readable project name from its conversation titles.

    Priority:
    1. Manual override in project_names.json (editable by user)
    2. Most-frequent token that looks like a project name (CamelCase/UPPER
       acronym or Chinese phrase, skipping generic tech keywords)
    3. Fallback: "项目 " + last 6 chars of gizmo_id
    """
    # 1. Manual override
    if PROJECT_NAMES_FILE.exists():
        try:
            overrides = json.loads(PROJECT_NAMES_FILE.read_text(encoding="utf-8"))
            if gizmo_id in overrides and isinstance(overrides[gizmo_id], str):
                return overrides[gizmo_id]
        except (json.JSONDecodeError, OSError, ValueError):
            pass

    # 2. Algorithmic derivation — prefer unique acronyms/nouns over tech keywords
    # Match: all-caps/CamelCase English tokens OR Chinese 2+ char phrases
    tokens = []
    for t in titles:
        tokens.extend(re.findall(r'[A-Z][A-Za-z0-9]{1,}|[\u4e00-\u9fff]{2,8}', t))

    if not tokens:
        return "项目 " + gizmo_id[-6:]

    n = len(titles)
    threshold = max(1, n * 0.15)  # appears in at least 15% of titles
    counter = Counter(w for w in tokens if w.lower() not in _TECH_KEYWORDS and len(w) >= 2)
    candidates = [(w, c) for w, c in counter.most_common(10) if c >= threshold]
    if candidates:
        return candidates[0][0]

    return "项目 " + gizmo_id[-6:]


# ── Request handler ───────────────────────────────────────────────────────────


class Handler(BaseHTTPRequestHandler):
    # Set by serve() before the server starts
    db_path: Path
    parse_report_path: Path

    def log_message(self, *_):  # silence default access log
        pass

    # ── Response helpers ──────────────────────────────────────────────────────

    def send_json(self, obj: object, status: int = 200) -> None:
        body = json.dumps(obj, default=str, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type",   "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path: Path) -> None:
        data = path.read_bytes()
        mime = MIME.get(path.suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        # Cache images for a day; never cache JS/CSS so changes are picked up immediately
        cache = "max-age=86400" if path.suffix not in (".html", ".js", ".css") else "no-cache"
        self.send_response(200)
        self.send_header("Content-Type",   mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control",  cache)
        self.end_headers()
        self.wfile.write(data)

    # ── Routing ───────────────────────────────────────────────────────────────

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path   = parsed.path
        qs     = dict(urllib.parse.parse_qsl(parsed.query))

        if path in ("/", "/index.html"):
            self.send_file(STATIC / "index.html")

        elif path.startswith("/static/"):
            name   = path[len("/static/"):]
            target = (STATIC / name).resolve()
            if target.is_relative_to(STATIC.resolve()) and target.is_file():
                self.send_file(target)
            else:
                self.send_error(404)

        elif path.startswith("/source/"):
            self._serve_source(urllib.parse.unquote(path[len("/source/"):]))

        elif path == "/api/conversations":
            self._api_list(qs)

        elif path.startswith("/api/conversation/"):
            raw_id = path[len("/api/conversation/"):]
            self._api_detail(urllib.parse.unquote(raw_id))

        elif path == "/api/gallery":
            self.send_json({"images": _GALLERY_IMAGES})

        elif path == "/api/projects":
            self._api_projects()

        elif path == "/api/parse-report":
            self._api_parse_report()

        else:
            self.send_error(404)

    # ── Source file serving ───────────────────────────────────────────────────

    def _serve_source(self, file_id: str) -> None:
        """Serve a file from the source index by its asset-pointer ID."""
        # Allow only safe characters (alphanumeric, dash, underscore, dot, slash for __dalle/)
        if not re.match(r'^[\w\-./]+$', file_id):
            self.send_error(400)
            return
        f = _SOURCE_INDEX.get(file_id)
        if f and f.exists():
            self.send_file(f)
        else:
            self.send_error(404)

    # ── API: conversation list / search ───────────────────────────────────────

    @staticmethod
    def _parse_int(qs: dict, key: str, default: int, *, min_value: int = 0, max_value: Optional[int] = None) -> int:
        raw = qs.get(key, "").strip()
        if not raw:
            value = default
        else:
            try:
                value = int(raw)
            except ValueError:
                value = default
        if max_value is not None:
            value = min(value, max_value)
        return max(value, min_value)

    def _api_list(self, qs: dict) -> None:
        q        = qs.get("q", "").strip()
        limit    = self._parse_int(qs, "limit", 50, min_value=1, max_value=200)
        offset   = self._parse_int(qs, "offset", 0, min_value=0)
        gizmo_id = qs.get("gizmo_id", "").strip()

        conn = open_db(self.db_path)
        try:
            if q:
                fq = fts_query(q)
                if gizmo_id:
                    rows = conn.execute(
                        """
                        SELECT c.id, c.title, c.create_time, c.update_time,
                               c.message_count, c.gizmo_id,
                               snippet(search_index, -1,
                                       '<mark>', '</mark>', '…', 28) AS snippet
                        FROM   search_index
                        JOIN   conversations c ON c.id = search_index.conversation_id
                        WHERE  search_index MATCH :q AND c.gizmo_id = :gizmo_id
                        ORDER  BY rank
                        LIMIT  :limit OFFSET :offset
                        """,
                        {"q": fq, "gizmo_id": gizmo_id, "limit": limit, "offset": offset},
                    ).fetchall()
                    total = conn.execute(
                        """SELECT COUNT(*) FROM search_index
                           JOIN conversations c ON c.id = search_index.conversation_id
                           WHERE search_index MATCH :q AND c.gizmo_id = :gizmo_id""",
                        {"q": fq, "gizmo_id": gizmo_id},
                    ).fetchone()[0]
                else:
                    rows = conn.execute(
                        """
                        SELECT c.id, c.title, c.create_time, c.update_time,
                               c.message_count, c.gizmo_id,
                               snippet(search_index, -1,
                                       '<mark>', '</mark>', '…', 28) AS snippet
                        FROM   search_index
                        JOIN   conversations c ON c.id = search_index.conversation_id
                        WHERE  search_index MATCH :q
                        ORDER  BY rank
                        LIMIT  :limit OFFSET :offset
                        """,
                        {"q": fq, "limit": limit, "offset": offset},
                    ).fetchall()
                    total = conn.execute(
                        """SELECT COUNT(*) FROM search_index
                           WHERE search_index MATCH :q""",
                        {"q": fq},
                    ).fetchone()[0]
            else:
                if gizmo_id:
                    rows = conn.execute(
                        """
                        SELECT id, title, create_time, update_time,
                               message_count, gizmo_id, preview AS snippet
                        FROM   conversations
                        WHERE  gizmo_id = :gizmo_id
                        ORDER  BY update_time DESC
                        LIMIT  :limit OFFSET :offset
                        """,
                        {"gizmo_id": gizmo_id, "limit": limit, "offset": offset},
                    ).fetchall()
                    total = conn.execute(
                        "SELECT COUNT(*) FROM conversations WHERE gizmo_id = :gizmo_id",
                        {"gizmo_id": gizmo_id},
                    ).fetchone()[0]
                else:
                    rows = conn.execute(
                        """
                        SELECT id, title, create_time, update_time,
                               message_count, gizmo_id, preview AS snippet
                        FROM   conversations
                        ORDER  BY update_time DESC
                        LIMIT  :limit OFFSET :offset
                        """,
                        {"limit": limit, "offset": offset},
                    ).fetchall()
                    total = conn.execute(
                        "SELECT COUNT(*) FROM conversations",
                    ).fetchone()[0]

            self.send_json({"total": total, "conversations": [dict(r) for r in rows]})

        except sqlite3.OperationalError as exc:
            self.send_json({"total": 0, "conversations": [], "error": str(exc)})
        finally:
            conn.close()

    # ── API: projects ─────────────────────────────────────────────────────────

    def _api_projects(self) -> None:
        conn = open_db(self.db_path)
        try:
            rows = conn.execute(
                """
                SELECT gizmo_id, COUNT(*) AS count
                FROM   conversations
                WHERE  gizmo_id != '' AND gizmo_id LIKE 'g-p-%'
                GROUP  BY gizmo_id
                ORDER  BY count DESC
                """
            ).fetchall()
            projects = []
            for r in rows:
                titles = [
                    t[0] for t in conn.execute(
                        "SELECT title FROM conversations WHERE gizmo_id = ?",
                        (r["gizmo_id"],)
                    ).fetchall()
                ]
                projects.append({
                    "gizmo_id": r["gizmo_id"],
                    "name":     _derive_project_name(titles, r["gizmo_id"]),
                    "count":    r["count"],
                })
            self.send_json({"projects": projects})
        finally:
            conn.close()

    # ── API: single conversation ──────────────────────────────────────────────

    def _api_detail(self, conv_id: str) -> None:
        conn = open_db(self.db_path)
        try:
            conv = conn.execute(
                "SELECT * FROM conversations WHERE id = ?", (conv_id,)
            ).fetchone()
            if not conv:
                self.send_error(404)
                return

            msgs = conn.execute(
                "SELECT role, content, create_time, seq FROM messages "
                "WHERE conversation_id = ? ORDER BY seq",
                (conv_id,),
            ).fetchall()

            self.send_json({
                "conversation": dict(conv),
                "messages":     [dict(m) for m in msgs],
            })
        finally:
            conn.close()

    # ── API: parse report ───────────────────────────────────────────────────

    def _api_parse_report(self) -> None:
        if not self.parse_report_path.exists():
            self.send_json({"exists": False, "report": None})
            return
        try:
            report = json.loads(self.parse_report_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError, ValueError) as exc:
            self.send_json({"exists": True, "report": None, "error": str(exc)}, status=500)
            return
        self.send_json({"exists": True, "report": report})


# ── Entry point ───────────────────────────────────────────────────────────────


def serve(
    port: int = 8000,
    db_path: Path = ROOT / "history.db",
    source_dir: Path = ROOT / "source",
) -> None:
    _build_source_index(source_dir)
    Handler.db_path = db_path
    Handler.parse_report_path = db_path.with_name(f"{db_path.stem}.parse_report.json")
    httpd = HTTPServer(("127.0.0.1", port), Handler)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    serve()
