#!/usr/bin/env python3
"""
Parse source/conversations.json → SQLite with FTS5.

Schema
------
conversations(id, title, create_time, update_time, message_count, preview, gizmo_id)
messages(id, conversation_id, role, content, create_time, seq)
search_index [fts5](conversation_id UNINDEXED, title, body)

Can also be run directly:
    python3 build_db.py [--source source/conversations.json] [--db history.db]
"""
import json
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

# ── Content-type handling ──────────────────────────────────────────────────────

# Roles whose messages we never show
SKIP_ROLES = frozenset({"system", "tool"})

# Content types we silently ignore
SKIP_CONTENT_TYPES = frozenset({
    "thoughts",
    "reasoning_recap",
    "user_editable_context",
    "tether_browsing_display",
    "tether_quote",
    "code",           # tool invocation JSON (search, browser, etc.) — not user-facing
})

CHAT_HTML_JSONDATA_RE = re.compile(r"var\s+jsonData\s*=\s*(\[.*?\]);", re.DOTALL)
EXPORT_ARTIFACT_GROUP_RE = re.compile(r"\ue200[\s\S]*?\ue201")
EXPORT_ARTIFACT_CHARS_RE = re.compile(r"[\ue200-\ue206\uf0fc]")
PRIVATE_USE_CHAR_RE = re.compile(r"[\ue000-\uf8ff]")
AUDIT_SAMPLE_LIMIT = 60


def _excerpt_around(text: str, start: int, end: int, radius: int = 20) -> str:
    left = max(0, start - radius)
    right = min(len(text), end + radius)
    before = text[left:start]
    hit = text[start:end]
    after = text[end:right]
    snippet = f"{before}[{hit}]{after}"
    snippet = re.sub(r"\s+", " ", snippet).strip()
    if left > 0:
        snippet = "..." + snippet
    if right < len(text):
        snippet = snippet + "..."
    return snippet


def strip_export_artifacts(text: str) -> str:
    """Remove known ChatGPT-export control glyphs without touching normal text."""
    if not text:
        return ""
    cleaned = EXPORT_ARTIFACT_GROUP_RE.sub("", text)
    return EXPORT_ARTIFACT_CHARS_RE.sub("", cleaned)


def _apply_artifact_policy(
    text: str,
    *,
    clean_artifacts: bool,
    audit_state: Optional[dict[str, Any]],
    audit_context: Optional[dict[str, Any]],
) -> str:
    if not text:
        return ""

    if audit_state is not None:
        matches = list(PRIVATE_USE_CHAR_RE.finditer(text))
        if matches:
            audit_state["messages_with_private_use"] += 1
            counts = audit_state["private_use_char_counts"]
            samples = audit_state["sample_contexts"]
            sample_limit = int(audit_state.get("sample_limit", AUDIT_SAMPLE_LIMIT))
            for match in matches:
                ch = match.group(0)
                key = f"U+{ord(ch):04X}"
                counts[key] = counts.get(key, 0) + 1
                if len(samples) < sample_limit:
                    sample = {
                        "codepoint": key,
                        "excerpt": _excerpt_around(text, match.start(), match.end()),
                    }
                    if audit_context:
                        sample.update(audit_context)
                    samples.append(sample)

    if clean_artifacts:
        return strip_export_artifacts(text)
    return text


def message_text(
    content: Any,
    *,
    clean_artifacts: bool,
    audit_state: Optional[dict[str, Any]],
    audit_context: Optional[dict[str, Any]],
) -> str:
    """Return displayable markdown text from a message content dict."""
    if isinstance(content, str):
        return _apply_artifact_policy(
            content,
            clean_artifacts=clean_artifacts,
            audit_state=audit_state,
            audit_context=audit_context,
        ).strip()
    if not isinstance(content, dict):
        return ""

    ct = (content or {}).get("content_type", "")

    if ct == "text":
        parts = content.get("parts", [])
        chunks = []
        for p in parts:
            if isinstance(p, str):
                # Canvas artifact parts arrive as a JSON string:
                # '{"name":"...", "type":"document", "content":"# markdown..."}'
                # Unwrap the inner markdown so it renders properly.
                stripped = p.strip()
                if stripped.startswith('{') and '"type"' in stripped and '"content"' in stripped:
                    try:
                        obj = json.loads(stripped)
                        if obj.get("type") in ("document", "canvas", "artifact") and isinstance(obj.get("content"), str):
                            chunks.append(obj["content"].strip())
                            continue
                    except (json.JSONDecodeError, AttributeError):
                        pass
                chunks.append(p)
            elif isinstance(p, dict):
                # Canvas / document artifacts embedded as dict parts
                doc = p.get("content") or p.get("text") or ""
                if isinstance(doc, str) and doc.strip():
                    chunks.append(doc.strip())
        return _apply_artifact_policy(
            "\n\n".join(chunks),
            clean_artifacts=clean_artifacts,
            audit_state=audit_state,
            audit_context=audit_context,
        ).strip()

    if ct == "multimodal_text":
        chunks = []
        for p in content.get("parts", []):
            if isinstance(p, str):
                chunks.append(p)
            elif isinstance(p, dict):
                if p.get("content_type") == "image_asset_pointer":
                    ptr = p.get("asset_pointer", "")
                    # Strip URI schemes: sediment://file_XXX or file-service://file-XXX
                    file_id = (
                        ptr.replace("file-service://", "")
                           .replace("sediment://", "")
                           .split("#")[0]
                    )
                    if file_id:
                        chunks.append(f"![image](/source/{file_id})")
                elif p.get("type") in ("document", "canvas", "artifact"):
                    # Explicit canvas/document parts
                    doc = p.get("content") or p.get("text") or ""
                    if isinstance(doc, str) and doc.strip():
                        chunks.append(doc.strip())
                else:
                    text = p.get("text") or p.get("content") or ""
                    if isinstance(text, str) and text:
                        chunks.append(text)
        return _apply_artifact_policy(
            "\n".join(c for c in chunks if c),
            clean_artifacts=clean_artifacts,
            audit_state=audit_state,
            audit_context=audit_context,
        ).strip()

    # Generic fallback: unknown content types that carry text directly
    # (e.g. content_type="document" or missing content_type)
    for key in ("text", "content"):
        val = content.get(key)
        if isinstance(val, str) and val.strip():
            return _apply_artifact_policy(
                val,
                clean_artifacts=clean_artifacts,
                audit_state=audit_state,
                audit_context=audit_context,
            ).strip()

    return ""


# ── Thread extraction ─────────────────────────────────────────────────────────


def extract_thread(mapping: dict, current_node: str) -> list:
    """
    Walk from current_node back to root via parent pointers.
    Returns messages in chronological order (root → leaf).
    Handles the branching case: current_node always points to the
    last message of the active branch.
    """
    path, seen = [], set()
    node_id = current_node
    while node_id and node_id in mapping and node_id not in seen:
        seen.add(node_id)
        node = mapping[node_id]
        if node.get("message"):
            path.append(node["message"])
        node_id = node.get("parent")
    path.reverse()
    return path


# ── Per-conversation parser ───────────────────────────────────────────────────


def parse_conversation(
    conv: dict,
    *,
    clean_artifacts: bool,
    audit_state: Optional[dict[str, Any]],
):
    """
    Returns (meta_dict, message_list, reason) or (None, [], reason) when the
    conversation has no usable messages.
    """
    if not isinstance(conv, dict):
        return None, [], "invalid_item_type"

    cid = conv.get("id") or conv.get("conversation_id")
    if not cid:
        return None, [], "missing_id"

    mapping     = conv.get("mapping") or {}
    if not isinstance(mapping, dict):
        return None, [], "invalid_mapping"
    current_node = conv.get("current_node")
    if not current_node:
        return None, [], "missing_current_node"

    thread = extract_thread(mapping, current_node)

    msgs = []
    for seq, msg in enumerate(thread):
        if not isinstance(msg, dict):
            continue
        role = (msg.get("author") or {}).get("role", "")
        if role in SKIP_ROLES:
            continue
        content = msg.get("content") or {}
        if isinstance(content, dict) and content.get("content_type") in SKIP_CONTENT_TYPES:
            continue
        text = message_text(
            content,
            clean_artifacts=clean_artifacts,
            audit_state=audit_state,
            audit_context={
                "conversation_id": cid,
                "role": role,
                "seq": seq,
            },
        )
        if not text:
            continue
        msgs.append({
            "conversation_id": cid,
            "role":            role,
            "content":         text,
            "create_time":     msg.get("create_time") or 0,
            "seq":             seq,
        })

    if not msgs:
        return None, [], "no_usable_messages"

    title = (conv.get("title") or "Untitled").strip()
    preview = next(
        (m["content"][:300] for m in msgs if m["role"] == "user"), ""
    )
    gizmo_id = conv.get("gizmo_id") or ""
    meta = {
        "id":            cid,
        "title":         title,
        "create_time":   conv.get("create_time") or 0,
        "update_time":   conv.get("update_time") or 0,
        "message_count": len(msgs),
        "preview":       preview,
        "gizmo_id":      gizmo_id if gizmo_id.startswith("g-p-") else "",
    }
    return meta, msgs, "ok"


def _extract_chat_html_json_data(raw_text: str) -> list:
    match = CHAT_HTML_JSONDATA_RE.search(raw_text)
    if not match:
        raise ValueError("No jsonData array found in chat.html.")
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError as exc:
        raise ValueError("Failed to parse jsonData array from chat.html.") from exc
    if not isinstance(data, list):
        raise ValueError("jsonData extracted from chat.html is not an array.")
    return data


def _load_conversations(source: Path) -> tuple[list, str]:
    raw_text = source.read_text(encoding="utf-8-sig")

    if source.suffix.lower() in (".html", ".htm"):
        return _extract_chat_html_json_data(raw_text), "chat_html_jsonData"

    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        if "jsonData" in raw_text:
            return _extract_chat_html_json_data(raw_text), "chat_html_jsonData"
        raise ValueError("Unsupported export format: invalid JSON.") from exc

    if isinstance(data, dict) and isinstance(data.get("conversations"), list):
        return data["conversations"], "json_wrapper_conversations"
    if isinstance(data, list):
        return data, "json_array"
    raise ValueError("conversations export must be a JSON array, an object with a 'conversations' array, or chat.html with jsonData.")


def _write_parse_report(
    report_path: Path,
    *,
    source: Path,
    source_format: str,
    total_items: int,
    indexed_conversations: int,
    skip_reasons: dict[str, int],
    artifact_audit: dict[str, Any],
) -> None:
    skipped_total = sum(skip_reasons.values())
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": str(source),
        "source_format": source_format,
        "total_items": total_items,
        "indexed_conversations": indexed_conversations,
        "skipped_total": skipped_total,
        "skip_reasons": dict(sorted(skip_reasons.items())),
        "artifact_audit": artifact_audit,
    }
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


# ── Schema ────────────────────────────────────────────────────────────────────

SCHEMA = """\
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS conversations;
DROP TABLE IF EXISTS search_index;

CREATE TABLE conversations (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    create_time   REAL,
    update_time   REAL,
    message_count INTEGER,
    preview       TEXT,
    gizmo_id      TEXT DEFAULT ''
);

CREATE TABLE messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    role            TEXT,
    content         TEXT,
    create_time     REAL,
    seq             INTEGER
);

CREATE INDEX idx_msg_conv ON messages (conversation_id, seq);

CREATE VIRTUAL TABLE search_index USING fts5(
    conversation_id UNINDEXED,
    title,
    body,
    tokenize = 'porter unicode61'
);
"""


# ── Build ─────────────────────────────────────────────────────────────────────


def build(
    source: Path,
    db_path: Path,
    *,
    clean_artifacts: bool = True,
    audit_artifacts: bool = True,
) -> None:
    print(f"Loading {source} …", flush=True)
    if not source.exists():
        raise FileNotFoundError(f"Input file not found: {source}")

    data, source_format = _load_conversations(source)

    total = len(data)
    print(f"{total} conversations found. Indexing…", flush=True)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    report_path = db_path.with_name(f"{db_path.stem}.parse_report.json")
    db = sqlite3.connect(db_path)
    try:
        db.executescript(SCHEMA)

        conv_rows, msg_rows, fts_rows = [], [], []
        skip_reasons: dict[str, int] = {}
        audit_state: Optional[dict[str, Any]] = None
        if audit_artifacts:
            audit_state = {
                "messages_with_private_use": 0,
                "private_use_char_counts": {},
                "sample_contexts": [],
                "sample_limit": AUDIT_SAMPLE_LIMIT,
            }

        for i, conv in enumerate(data):
            if i % 100 == 0:
                sys.stderr.write(f"\r  {i:>5}/{total}")
                sys.stderr.flush()

            try:
                meta, msgs, reason = parse_conversation(
                    conv,
                    clean_artifacts=clean_artifacts,
                    audit_state=audit_state,
                )
            except Exception:
                skip_reasons["parse_exception"] = skip_reasons.get("parse_exception", 0) + 1
                continue
            if meta is None:
                skip_reasons[reason] = skip_reasons.get(reason, 0) + 1
                continue

            conv_rows.append(meta)
            msg_rows.extend(msgs)
            fts_rows.append((
                meta["id"],
                meta["title"],
                "\n".join(m["content"] for m in msgs),
            ))

        sys.stderr.write(f"\r  {total}/{total}\n")

        db.executemany(
            "INSERT OR REPLACE INTO conversations "
            "VALUES (:id, :title, :create_time, :update_time, :message_count, :preview, :gizmo_id)",
            conv_rows,
        )
        db.executemany(
            "INSERT INTO messages (conversation_id, role, content, create_time, seq) "
            "VALUES (:conversation_id, :role, :content, :create_time, :seq)",
            msg_rows,
        )
        db.executemany("INSERT INTO search_index VALUES (?, ?, ?)", fts_rows)

        db.commit()

        artifact_audit = {
            "cleaning_enabled": bool(clean_artifacts),
            "audit_enabled": bool(audit_artifacts),
            "messages_with_private_use": 0,
            "private_use_char_counts": {},
            "sample_contexts": [],
        }
        if audit_state is not None:
            artifact_audit["messages_with_private_use"] = int(audit_state["messages_with_private_use"])
            artifact_audit["private_use_char_counts"] = dict(sorted(audit_state["private_use_char_counts"].items()))
            artifact_audit["sample_contexts"] = audit_state["sample_contexts"]

        _write_parse_report(
            report_path,
            source=source,
            source_format=source_format,
            total_items=total,
            indexed_conversations=len(conv_rows),
            skip_reasons=skip_reasons,
            artifact_audit=artifact_audit,
        )
    finally:
        db.close()
    skipped_total = sum(skip_reasons.values())
    if skipped_total:
        print(f"Skipped {skipped_total} item(s): {skip_reasons}", flush=True)
    print(f"Parse report written → {report_path}")
    print(f"Done — {len(conv_rows)} conversations indexed → {db_path}")


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description="Build ChatGPT history search database")
    ap.add_argument("--source", default="source/conversations.json",
                    help="Path to conversations.json  (default: source/conversations.json)")
    ap.add_argument("--db",     default="history.db",
                    help="Output SQLite database path  (default: history.db)")
    ap.add_argument(
        "--artifact-cleaning",
        default="on",
        choices=["on", "off"],
        help="Whether to remove known export artifact glyphs in indexed content (default: on)",
    )
    ap.add_argument(
        "--artifact-audit",
        default="on",
        choices=["on", "off"],
        help="Whether to audit private-use glyphs and include stats in parse report (default: on)",
    )
    args = ap.parse_args()
    build(
        Path(args.source),
        Path(args.db),
        clean_artifacts=(args.artifact_cleaning == "on"),
        audit_artifacts=(args.artifact_audit == "on"),
    )
