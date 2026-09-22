#!/usr/bin/env python3
"""個案管理工具的本機伺服器。

只用 Python 3 標準函式庫，不需要 pip install。

    python3 server.py            # 預設 http://127.0.0.1:8765
    python3 server.py --port 9000
    python3 server.py --data /path/to/data

資料一律存成 CSV / Markdown，放在 data/ 底下，可以直接用 Excel 或
文字編輯器打開來改；改完重新整理網頁就會看到。
"""

from __future__ import annotations

import argparse
import csv
import json
import mimetypes
import os
import shutil
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT, "web")
SAMPLE_DIR = os.path.join(ROOT, "sample_data")

# Excel 打開 UTF-8 CSV 需要 BOM，否則中文會變亂碼。
ENCODING = "utf-8-sig"

# 每張表的欄位順序。寫檔時固定照這個順序，手動編輯過的檔案也會被正規化。
SCHEMA: dict[str, dict] = {
    "patients": {
        "file": "patients.csv",
        "key": "patient_id",
        "columns": [
            "patient_id", "name", "batch_no", "bed_no", "admission_date",
            "attending", "ot_therapist", "status", "diagnosis", "note",
        ],
    },
    "activities": {
        "file": "activities.csv",
        "key": "activity_id",
        "columns": [
            "activity_id", "patient_id", "date", "activity_name",
            "description", "tags", "participation",
        ],
    },
    "cotes": {
        "file": "cotes.csv",
        "key": "cotes_id",
        # item 分數欄位在載入設定檔後動態補上
        "columns": ["cotes_id", "patient_id", "assess_date", "rater", "note"],
        "dynamic_columns": "cotes_items",
    },
    "goals": {
        "file": "goals.csv",
        "key": "goal_id",
        "columns": [
            "goal_id", "patient_id", "term", "content", "set_date",
            "target_date", "status", "review_note",
        ],
    },
    "meetings": {
        "file": "meetings.csv",
        "key": "meeting_id",
        "columns": [
            "meeting_id", "patient_id", "date", "motivation", "attention",
            "potential_level", "potential_items", "summary",
        ],
    },
}

CONFIG_FILES = {
    "cotes_items": ("config/cotes_items.csv", "csv"),
    "options": ("config/options.json", "json"),
}


class Store:
    """把 data/ 目錄當成資料庫用。每次讀寫都直接碰檔案，沒有快取。

    這樣做的好處是治療師可以隨時用 Excel 改檔案，程式不會拿到過期資料；
    代價是不適合十萬列等級的資料量，但一間病房的個案量遠遠用不到。
    """

    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        self.lock = threading.Lock()
        self._ensure_data_dir()

    # ---------- 初始化 ----------

    def _ensure_data_dir(self) -> None:
        if os.path.isdir(self.data_dir) and os.listdir(self.data_dir):
            return
        os.makedirs(self.data_dir, exist_ok=True)
        if os.path.isdir(SAMPLE_DIR):
            for entry in os.listdir(SAMPLE_DIR):
                src = os.path.join(SAMPLE_DIR, entry)
                dst = os.path.join(self.data_dir, entry)
                if os.path.isdir(src):
                    shutil.copytree(src, dst, dirs_exist_ok=True)
                else:
                    shutil.copy2(src, dst)
            print(f"[init] 已從 sample_data/ 建立示範資料到 {self.data_dir}")

    def path(self, *parts: str) -> str:
        return os.path.join(self.data_dir, *parts)

    # ---------- 設定檔 ----------

    def cotes_items(self) -> list[dict]:
        p = self.path(*CONFIG_FILES["cotes_items"][0].split("/"))
        if not os.path.exists(p):
            return []
        return [r for r in self._read_csv(p) if r.get("item_code")]

    def options(self) -> dict:
        p = self.path(*CONFIG_FILES["options"][0].split("/"))
        if not os.path.exists(p):
            return {}
        with open(p, encoding="utf-8") as fh:
            return json.load(fh)

    def columns_for(self, table: str) -> list[str]:
        spec = SCHEMA[table]
        cols = list(spec["columns"])
        if spec.get("dynamic_columns") == "cotes_items":
            cols += [i["item_code"] for i in self.cotes_items()]
        return cols

    # ---------- CSV ----------

    @staticmethod
    def _read_csv(path: str) -> list[dict]:
        if not os.path.exists(path):
            return []
        with open(path, encoding=ENCODING, newline="") as fh:
            return [dict(row) for row in csv.DictReader(fh)]

    def read(self, table: str) -> list[dict]:
        rows = self._read_csv(self.path(SCHEMA[table]["file"]))
        cols = self.columns_for(table)
        out = []
        for row in rows:
            clean = {c: (row.get(c) or "") for c in cols}
            # 保留手動加在 CSV 上的額外欄位，不要默默吃掉使用者的資料
            for k, v in row.items():
                if k and k not in clean:
                    clean[k] = v or ""
            out.append(clean)
        return out

    def write(self, table: str, rows: list[dict]) -> None:
        cols = self.columns_for(table)
        extra = []
        for row in rows:
            for k in row:
                if k not in cols and k not in extra:
                    extra.append(k)
        cols = cols + extra
        path = self.path(SCHEMA[table]["file"])
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding=ENCODING, newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                writer.writerow({c: row.get(c, "") for c in cols})
        os.replace(tmp, path)

    def upsert(self, table: str, row: dict) -> dict:
        key = SCHEMA[table]["key"]
        with self.lock:
            rows = self.read(table)
            rid = (row.get(key) or "").strip()
            if not rid:
                rid = self._next_id(table, rows)
                row[key] = rid
            for i, existing in enumerate(rows):
                if existing.get(key) == rid:
                    existing.update(row)
                    rows[i] = existing
                    break
            else:
                rows.append(row)
            self.write(table, rows)
        return row

    def delete(self, table: str, rid: str) -> bool:
        key = SCHEMA[table]["key"]
        with self.lock:
            rows = self.read(table)
            kept = [r for r in rows if r.get(key) != rid]
            if len(kept) == len(rows):
                return False
            self.write(table, kept)
        return True

    @staticmethod
    def _next_id(table: str, rows: list[dict]) -> str:
        key = SCHEMA[table]["key"]
        prefix = {
            "patients": "P", "activities": "A", "cotes": "C",
            "goals": "G", "meetings": "M",
        }[table]
        biggest = 0
        for r in rows:
            v = (r.get(key) or "")
            if v.startswith(prefix) and v[1:].isdigit():
                biggest = max(biggest, int(v[1:]))
        return f"{prefix}{biggest + 1:04d}"

    # ---------- 病史長文 ----------

    def note_path(self, patient_id: str) -> str:
        safe = "".join(c for c in patient_id if c.isalnum() or c in "-_")
        if not safe:
            raise ValueError("invalid patient id")
        return self.path("notes", f"{safe}.md")

    def read_note(self, patient_id: str) -> str:
        p = self.note_path(patient_id)
        if not os.path.exists(p):
            return ""
        with open(p, encoding="utf-8") as fh:
            return fh.read()

    def write_note(self, patient_id: str, text: str) -> None:
        p = self.note_path(patient_id)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, p)

    # ---------- 一次撈全部 ----------

    def snapshot(self) -> dict:
        data = {t: self.read(t) for t in SCHEMA}
        data["cotes_items"] = self.cotes_items()
        data["options"] = self.options()
        data["notes"] = {
            p["patient_id"]: self.read_note(p["patient_id"])
            for p in data["patients"] if p.get("patient_id")
        }
        return data


class Handler(SimpleHTTPRequestHandler):
    store: Store  # 由 main() 掛上

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    # 安靜一點，只印錯誤
    def log_message(self, fmt, *args):
        if not str(args[1] if len(args) > 1 else "").startswith("2"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---------- helpers ----------

    def _json(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _segments(self):
        path = unquote(urlparse(self.path).path)
        return [s for s in path.split("/") if s]

    # ---------- routes ----------

    def do_GET(self):
        seg = self._segments()
        if seg and seg[0] == "api":
            try:
                if seg[1:] == ["data"]:
                    return self._json(self.store.snapshot())
                if len(seg) == 3 and seg[1] == "notes":
                    return self._json({"text": self.store.read_note(seg[2])})
            except Exception as exc:  # noqa: BLE001
                return self._json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)
        return super().do_GET()

    def do_POST(self):
        seg = self._segments()
        try:
            if len(seg) == 3 and seg[:2] == ["api", "rows"] and seg[2] in SCHEMA:
                return self._json(self.store.upsert(seg[2], self._body()))
        except Exception as exc:  # noqa: BLE001
            return self._json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
        return self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def do_PUT(self):
        seg = self._segments()
        try:
            if len(seg) == 3 and seg[1] == "notes":
                self.store.write_note(seg[2], self._body().get("text", ""))
                return self._json({"ok": True})
        except Exception as exc:  # noqa: BLE001
            return self._json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
        return self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self):
        seg = self._segments()
        try:
            if len(seg) == 4 and seg[:2] == ["api", "rows"] and seg[2] in SCHEMA:
                ok = self.store.delete(seg[2], seg[3])
                return self._json({"ok": ok}, HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND)
        except Exception as exc:  # noqa: BLE001
            return self._json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
        return self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)


def main() -> int:
    parser = argparse.ArgumentParser(description="個案管理工具本機伺服器")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--data", default=os.path.join(ROOT, "data"))
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    mimetypes.add_type("text/javascript", ".js")
    Handler.store = Store(os.path.abspath(args.data))

    httpd = HTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}/"
    print(f"個案管理工具已啟動：{url}")
    print(f"資料目錄：{Handler.store.data_dir}")
    print("按 Ctrl+C 結束。")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已結束。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
