#!/usr/bin/env python3
"""
ChatGPT History Viewer
======================
Place your exported conversations.json in a source/ directory, then run:

    python3 app.py

Requires Python 3.9+. No third-party packages needed.
"""
import sys
import threading
import webbrowser
from pathlib import Path

ROOT    = Path(__file__).resolve().parent
DB_PATH = ROOT / "history.db"
SOURCE_JSON = ROOT / "source" / "conversations.json"
SOURCE_HTML = ROOT / "source" / "chat.html"
PORT    = 7823


def resolve_source_file() -> Path | None:
    if SOURCE_JSON.exists():
        return SOURCE_JSON
    if SOURCE_HTML.exists():
        return SOURCE_HTML
    return None


def main() -> None:
    source = resolve_source_file()
    if source is None:
        print(f"Error: neither {SOURCE_JSON} nor {SOURCE_HTML} exists.")
        print("Export your ChatGPT history and place conversations.json or chat.html in source/")
        sys.exit(1)

    if not DB_PATH.exists():
        print("First run — building search index (may take ~30 s for large exports)…")
        from build_db import build

        build(source, DB_PATH)

    from server import serve

    url = f"http://127.0.0.1:{PORT}"
    print(f"ChatGPT History → {url}  (Ctrl-C to quit)")
    threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    serve(port=PORT, db_path=DB_PATH)


if __name__ == "__main__":
    main()
