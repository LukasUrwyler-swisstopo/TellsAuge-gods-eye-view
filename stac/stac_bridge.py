"""
stac_bridge.py – lokale Brücke zwischen "Tell’s Auge" (Browser) und dem
STAC-Monitor (stac-monitor/api/stac_api.py).

Warum eine Brücke? Prüfung (HEAD), Downloads in einen Ordner auf der Festplatte
und der Firmenproxy mit Rückfall auf Direktverbindung laufen in Python, genau
wie im Tkinter-GUI (dieselben Funktionen aus stac_api.py). Das Register
"STAC-Monitor" bekommt nur Items, Prüfresultate und Exporttexte.

Zugangsdaten braucht es keine: Die STAC-API und die Assets sind zum Lesen
öffentlich, und die Brücke liest nur.

Sicherheit
* bindet nur an 127.0.0.1
* jede Anfrage braucht den Token (Header X-GEV-Bridge-Token); main.py erzeugt
  ihn und gibt ihn nur dem Vite-Proxy – der Browser kennt ihn nicht
* zusätzlich Header X-GEV-Request: 1 (eine fremde Webseite bräuchte dafür einen
  CORS-Preflight, den niemand beantwortet) und eine Host-/Origin-Prüfung

Aufruf (normalerweise durch main/main.py):
    py -3 stac/stac_bridge.py --port 4290      (Token: Umgebung GEV_STAC_BRIDGE_TOKEN)
"""

from __future__ import annotations

import argparse
import collections
import concurrent.futures
import json
import logging
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from datetime import datetime
from email.utils import parsedate
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

# Projektordner TellsAuge/ (diese Datei liegt in TellsAuge/stac/).
BASE_DIR = Path(__file__).resolve().parent.parent
MONITOR_DIR = Path(os.environ.get("GEV_STAC_MONITOR_DIR") or BASE_DIR / "stac-monitor")
HOST = "127.0.0.1"
DEFAULT_PORT = 4290
MAX_BODY_BYTES = 16 * 1024 * 1024
MAX_GLOBE_ITEMS = 40
LOADED_SO_FAR_RE = re.compile(r"bisher (\d+) Items")

log = logging.getLogger("gev-stac-bridge")

# Die STAC-Monitor-API laden. Fehlt `requests`, startet die Brücke trotzdem und
# meldet im Register, was zu tun ist.
sys.path.insert(0, str(MONITOR_DIR))
try:
    from api import stac_api as api  # noqa: E402
    IMPORT_ERROR: Optional[str] = None
except ModuleNotFoundError as exc:
    api = None
    IMPORT_ERROR = (
        f"Python-Paket '{exc.name}' fehlt – installieren mit:  py -3 -m pip install {exc.name}"
        if exc.name in ("requests", "urllib3")
        else f"STAC-Monitor nicht gefunden ({MONITOR_DIR}): {exc}"
    )
except Exception as exc:  # pragma: no cover - defekte Installation
    api = None
    IMPORT_ERROR = f"STAC-Monitor nicht ladbar: {exc}"

# Items, die planmässig kein Thumbnail haben (Tagesübersichten), wie im GUI.
NO_THUMB_EXCLUDE_SUBSTR = "23595900"
LARGE_ASSET_HINT = (
    '  >50GB - Download nur per HTTP Range-Requests möglich (CloudFront-'
    'Limit), siehe swisstopo-Anleitung "Downloading Large Assets (> 50 GB)": '
    'https://docs.geo.admin.ch/download-data/stac-api/large-assets.html'
)


# ─── Hilfsfunktionen (wie GUI_STACmonitor.py) ────────────────────────────────

def fmt_size(size_bytes: Optional[int]) -> str:
    if size_bytes is None:
        return "–"
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 ** 2:
        return f"{size_bytes / 1024:.1f} KB"
    if size_bytes < 1024 ** 3:
        return f"{size_bytes / 1024 ** 2:.1f} MB"
    return f"{size_bytes / 1024 ** 3:.2f} GB"


def fmt_date(lm_str: Optional[str]) -> str:
    """HTTP Last-Modified → YYYY-MM-DD."""
    if not lm_str:
        return "–"
    try:
        t = parsedate(lm_str)
        if t:
            return f"{t[0]}-{t[1]:02d}-{t[2]:02d}"
    except Exception:
        pass
    return lm_str[:10]


def status_label(sc: Optional[int]) -> Tuple[str, str]:
    """(Anzeigetext, Art) für einen HTTP-Status; Art: ok | err | warn | none."""
    if sc is None:
        return "–", "none"
    if sc == 200:
        return "✓ 200", "ok"
    if sc == -4:
        return "✓ >50GB", "ok"
    if sc > 0:
        return f"✗ {sc}", "err"
    if sc == -2:
        return "✗ timeout", "warn"
    return "✗ err", "warn"


def asset_matches(href: str, key: str, exts: List[str], terms: List[str]) -> bool:
    href_l = (href or "").lower()
    key_l = key.lower()
    if exts and not any(href_l.endswith(e) or key_l.endswith(e) for e in exts):
        return False
    # Treffer im Key oder Dateinamen, nicht im ganzen Pfad (sonst matcht die
    # Collection-ID in jeder URL).
    fname_l = href_l.rsplit("/", 1)[-1]
    if terms and not any(t in key_l or t in fname_l for t in terms):
        return False
    return True


def is_thumb(key: str, aval: Dict) -> bool:
    return api.is_thumbnail_asset(key) or api.is_thumbnail_asset(aval.get("href", ""))


def hidden_asset(key: str, aval: Dict) -> bool:
    """Assets, die die Liste nicht zeigt (Vorgabe von Lukas): Vorschaubilder
    (thumbnail.jpg) und die 16-Bit-DOP der ADS-Streifen (…-nrgb-16bit.tif,
    zu gross und zu langsam für die Darstellung in Tell’s Auge)."""
    return is_thumb(key, aval) or key.lower().endswith("-nrgb-16bit.tif")


def lacks_description(key: str, aval: Dict) -> bool:
    """Asset ohne (bzw. mit leerer) description; Thumbnails ausgenommen."""
    if is_thumb(key, aval):
        return False
    return not str(aval.get("description") or "").strip()


def item_has_thumbnail(item: Dict) -> bool:
    return any(is_thumb(k, v) for k, v in item.get("assets", {}).items())


def item_only_thumbnail(item: Dict) -> bool:
    assets = item.get("assets", {})
    if len(assets) != 1:
        return False
    (k, v), = assets.items()
    return is_thumb(k, v)


def sanitize_filename(name: str) -> str:
    return re.sub(r'[<>:"/\\|?*]', "_", name)


def display_id(iid: str) -> str:
    prefix = api.COLLECTION_ID + "_"
    return iid[len(prefix):] if iid.startswith(prefix) else iid


def stamp() -> str:
    return datetime.now().strftime("%Y-%m-%d_%H%M%S")


class Cancelled(Exception):
    """Vom Register abgebrochen."""


# ─── Hintergrundaufträge (Laden, Prüfen, Download) ──────────────────────────

class Job:
    def __init__(self, kind: str):
        self.id = secrets.token_hex(6)
        self.kind = kind
        self.total = 0
        self.done = 0
        self.results: List[Dict] = []
        self.finished = False
        self.error: Optional[str] = None
        self.summary = ""
        self.current: Optional[Dict] = None
        self.cancel = threading.Event()
        self.created = time.monotonic()
        self.lock = threading.Lock()

    def add(self, result: Dict) -> None:
        with self.lock:
            self.results.append(result)
            self.done += 1

    def snapshot(self, cursor: int) -> Dict:
        with self.lock:
            cursor = max(0, min(cursor, len(self.results)))
            return {
                "id": self.id,
                "kind": self.kind,
                "total": self.total,
                "done": self.done,
                "finished": self.finished,
                "cancelled": self.cancel.is_set(),
                "error": self.error,
                "summary": self.summary,
                "current": self.current,
                "results": self.results[cursor:],
                "cursor": len(self.results),
            }


# ─── Zustand des Monitors (ein Benutzer, eine Sitzung) ──────────────────────

class MonitorState:
    def __init__(self):
        self.lock = threading.RLock()
        self.env = "PROD"
        self.base_url = api.ENVIRONMENTS[self.env] if api else ""
        # Keine Anmeldung: Lesen ist öffentlich (stac_api nimmt auth=None).
        self.auth: Optional[Tuple[str, str]] = None
        self.items: List[Dict] = []
        self.asset_info: Dict[str, Dict[str, Dict]] = {}
        self.jobs: Dict[str, Job] = {}
        # Laden der Collection (beim Start vorgeladen, sonst per Register);
        # höchstens eines zugleich, die Items gelten für alle Register.
        self.load_job: Optional[Job] = None
        self.log_lines: collections.deque = collections.deque(maxlen=600)
        self.log_seq = 0

    # Protokoll wie das Log-Fenster des GUIs
    def add_log(self, text: str) -> None:
        for line in str(text).rstrip().splitlines():
            if not line.strip():
                continue
            with self.lock:
                self.log_seq += 1
                self.log_lines.append((self.log_seq, f"{datetime.now():%H:%M:%S}  {line}"))
            log.info("%s", line)

    def log_since(self, seq: int) -> Dict:
        with self.lock:
            lines = [text for n, text in self.log_lines if n > seq]
            return {"lines": lines, "seq": self.log_seq}

    def start_job(self, kind: str, target, *args) -> Job:
        job = Job(kind)
        with self.lock:
            # Erledigte Aufträge nach 15 min vergessen.
            for jid in [j for j, old in self.jobs.items()
                        if old.finished and time.monotonic() - old.created > 900]:
                self.jobs.pop(jid, None)
            self.jobs[job.id] = job

        def run():
            try:
                target(job, *args)
            except Cancelled:
                job.summary = job.summary or "Abgebrochen."
            except Exception as exc:  # Meldung ans Register, Details ins Log
                log.exception("Auftrag %s fehlgeschlagen", kind)
                job.error = str(exc) or exc.__class__.__name__
            finally:
                job.current = None
                job.finished = True

        threading.Thread(target=run, name=f"stac-{kind}", daemon=True).start()
        return job

    # ── Laden ──
    def start_load(self) -> Job:
        """Ganze Collection laden; läuft schon ein Laden, dieses zurückgeben."""
        with self.lock:
            if self.load_job is None or self.load_job.finished:
                self.load_job = self.start_job("load", self.run_load, "")
            return self.load_job

    def load_state(self) -> Dict:
        """Für /api/status: laufendes Laden (Job-Id) bzw. Fehler des letzten."""
        job = self.load_job
        if job is None:
            return {"loadJob": None, "loadError": None}
        if not job.finished:
            # Zwischenstand (Ladeanzeige von Tell’s Auge, app/loaderStacCount.js)
            return {"loadJob": job.id, "loadError": None, "loadedSoFar": job.done}
        return {"loadJob": None, "loadError": job.error}

    def run_load(self, job: Job, search: str) -> None:
        with self.lock:
            self.items = []
            self.asset_info = {}
        if search:
            self.add_log(f"[Laden] Prüfe exakte Item-ID: {search} …")
            item = api.get_item_direct(self.base_url, self.auth, search)
            if item is not None:
                with self.lock:
                    self.items = [item]
                job.summary = f"{item['id']} geladen (Direct-Lookup)."
                self.add_log(f"[OK] {job.summary}")
                return
            self.add_log("[Info] Keine exakte Übereinstimmung – lade gesamte Collection …")
        else:
            self.add_log("[Laden] Lade gesamte Collection …")

        def log_fn(text):
            if job.cancel.is_set():
                raise Cancelled()
            # "Paginierung … bisher N Items geladen" (stac_api) als Zwischenstand
            match = LOADED_SO_FAR_RE.search(str(text))
            if match:
                job.done = int(match.group(1))
            self.add_log(text)

        try:
            items = api.get_collection_items(self.base_url, self.auth, log_fn=log_fn)
        except api.requests.HTTPError as exc:
            code = exc.response.status_code if exc.response is not None else "?"
            raise ValueError(f"STAC-API: HTTP {code}")
        with self.lock:
            self.items = items
        job.summary = f"{len(items)} Items geladen ({self.env})."
        self.add_log(f"[OK] {job.summary}")

    # ── Filter (wie _apply_filters + _populate_tree) ──
    @staticmethod
    def parse_filters(data: Dict) -> Dict:
        allowed = {ext for _, exts in api.EXT_PRESETS for ext in exts}
        return {
            "year": str(data.get("year") or "").strip(),
            "area": str(data.get("area") or "").strip(),
            "search": str(data.get("search") or "").strip(),
            "exts": [e for e in data.get("exts") or [] if e in allowed],
            "term": str(data.get("term") or "").strip().lower(),
            "errors": bool(data.get("errors")),
            "noDesc": bool(data.get("noDesc")),
            "noThumb": bool(data.get("noThumb")),
            "onlyThumb": bool(data.get("onlyThumb")),
        }

    def is_error(self, iid: str, ak: str) -> bool:
        info = self.asset_info.get(iid, {}).get(ak)
        return bool(info) and info.get("status") not in (200, -4)

    def is_large(self, iid: str, ak: str) -> bool:
        info = self.asset_info.get(iid, {}).get(ak)
        if not info:
            return False
        if info.get("status") == -4:
            return True
        size = info.get("size_bytes")
        return bool(size and size > api.LARGE_ASSET_THRESHOLD_BYTES)

    def visible(self, f: Dict) -> List[Tuple[Dict, List[str]]]:
        """Gefilterte Items (neueste zuerst) mit ihren sichtbaren Asset-Keys."""
        with self.lock:
            items = list(self.items)
        if f["search"]:
            items = api.filter_items(items, f["search"])
        if f["year"]:
            items = [it for it in items if api.stac_item_year(it) == f["year"]]
        if f["area"]:
            needle = f["area"].lower()
            items = [it for it in items if needle in api.stac_item_area(it).lower()]
        exts, terms = f["exts"], ([f["term"]] if f["term"] else [])
        narrowing = bool(exts or terms or f["errors"] or f["noDesc"])
        # Vorschaubilder und 16-Bit-DOP nicht listen (hidden_asset); nur der
        # Filter "nur Thumbnail" zeigt die Vorschaubilder.
        listed = (lambda k, v: True) if f["onlyThumb"] else (lambda k, v: not hidden_asset(k, v))
        out = []
        for it in items:
            iid = it.get("id", "")
            assets = {k: v for k, v in it.get("assets", {}).items() if listed(k, v)}
            if narrowing:
                keys = [k for k, v in assets.items()
                        if asset_matches(v.get("href", ""), k, exts, terms)
                        and (not f["errors"] or self.is_error(iid, k))
                        and (not f["noDesc"] or lacks_description(k, v))]
                if not keys:
                    continue
            else:
                keys = list(assets.keys())
                if not keys:
                    continue
            if f["noThumb"] and (item_has_thumbnail(it) or NO_THUMB_EXCLUDE_SUBSTR in iid.lower()):
                continue
            if f["onlyThumb"] and not item_only_thumbnail(it):
                continue
            out.append((it, sorted(keys)))
        out.sort(key=lambda entry: api.stac_item_acq_date(entry[0]), reverse=True)
        return out

    def present_items(self, f: Dict) -> Dict:
        rows = []
        n_assets = 0
        faulty = False
        for it, keys in self.visible(f):
            iid = it["id"]
            info_map = self.asset_info.get(iid, {})
            assets = []
            for ak in keys:
                aval = it.get("assets", {}).get(ak, {})
                href = aval.get("href", "")
                info = info_map.get(ak)
                text, kind = status_label(info.get("status") if info else None)
                faulty = faulty or kind in ("err", "warn")
                entry = {
                    "key": ak,
                    "ext": Path(urlparse(href).path).suffix if href else (aval.get("type") or "")[:22],
                    # STAC-Medientyp (z.B. "...; profile=cloud-optimized" bzw.
                    # "application/vnd.laszip+copc") für die Spalte "Typ".
                    "mediaType": str(aval.get("type") or ""),
                    "area": api.asset_area(aval),
                    "status": text,
                    "kind": kind,
                    "size": fmt_size(info.get("size_bytes")) if info else "–",
                    "modified": fmt_date(info.get("last_modified")) if info else "–",
                }
                if api.is_cog_asset(href):
                    entry["cog"] = True
                if is_thumb(ak, aval):
                    entry["thumb"] = True
                if not str(aval.get("description") or "").strip():
                    entry["noDesc"] = True
                assets.append(entry)
            n_assets += len(assets)
            rows.append({
                "id": iid,
                "display": display_id(iid),
                "area": api.stac_item_area(it),
                "date": api.stac_item_acq_date(it),
                "year": api.stac_item_year(it),
                "browser": api.browser_url(self.env, iid),
                "assets": assets,
            })
        return {
            "items": rows,
            "itemCount": len(rows),
            "assetCount": n_assets,
            "collectionCount": len(self.items),
            # wie _has_faulty_assets: nur geprüfte Assets zählen
            "faulty": faulty,
        }

    def selected_pairs(self, f: Dict, selection: List[str]) -> List[Tuple[Dict, List[str]]]:
        chosen = set(selection or [])
        out = []
        for it, keys in self.visible(f):
            picked = [k for k in keys if f"{it['id']}::{k}" in chosen]
            if picked:
                out.append((it, picked))
        return out

    # ── Prüfen (HEAD) aller gelisteten Assets ──
    def run_check(self, job: Job, f: Dict) -> None:
        listed = self.visible(f)
        tasks = [(it["id"], k, it["assets"][k].get("href", ""))
                 for it, keys in listed for k in keys
                 if it["assets"][k].get("href")]
        empty = [it["id"] for it, keys in listed if not keys]
        job.total = len(tasks)
        self.add_log(f"[Prüfung] {len(tasks)} Assets aus allen aufgelisteten Items …")
        if empty:
            self.add_log(f"[Prüfung] {len(empty)} Item(s) ohne Assets (leer): " + ", ".join(sorted(empty)))
        ok = err = 0
        total_bytes = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            futures = {pool.submit(api.check_asset_info, href, self.auth): (iid, ak)
                       for iid, ak, href in tasks}
            for fut in concurrent.futures.as_completed(futures):
                if job.cancel.is_set():
                    pool.shutdown(wait=False, cancel_futures=True)
                    raise Cancelled()
                iid, ak = futures[fut]
                try:
                    info = fut.result()
                except Exception:
                    info = {"status": -3, "size_bytes": None, "last_modified": None}
                with self.lock:
                    self.asset_info.setdefault(iid, {})[ak] = info
                sc = info.get("status")
                text, kind = status_label(sc)
                if sc in (200, -4):
                    ok += 1
                    total_bytes += info.get("size_bytes") or 0
                elif sc is not None:
                    err += 1
                    self.add_log(f"  {ak}  →  {text}  {fmt_size(info.get('size_bytes'))}")
                job.add({
                    "id": f"{iid}::{ak}",
                    "status": text,
                    "kind": kind,
                    "size": fmt_size(info.get("size_bytes")),
                    "modified": fmt_date(info.get("last_modified")),
                })
        job.summary = (f"✓ {ok} OK   ✗ {err} Fehler  |  Gesamtgrösse (OK): {fmt_size(total_bytes)}")
        self.add_log(f"[Prüfung] Fertig: {job.summary}")

    # ── Exporte (wie die Buttons "Export Links") ──
    def export(self, kind: str, f: Dict, selection: List[str]) -> Dict:
        pairs = self.selected_pairs(f, selection)
        if not pairs:
            raise ValueError("Keine ausgewählten Assets nach Filter.")
        if kind == "browser":
            blocks = []
            for it, _ in pairs:
                info = " ".join(v for v in (api.stac_item_year(it), api.stac_item_area(it)) if v)
                blocks.append("\n".join([
                    f"info: {info}",
                    f"item: {display_id(it['id'])};",
                    f"- {api.browser_url(self.env, it['id'], include_lang=False)}",
                ]))
            return {"content": "\n\n\n".join(blocks) + "\n",
                    "filename": f"item_STAC-Browser-Links_{stamp()}.txt",
                    "message": f"{len(blocks)} Item(s)"}
        if kind == "json":
            features = []
            count = 0
            for it, keys in pairs:
                assets = {k: it["assets"][k] for k in keys}
                features.append(api.build_stac_item(it, assets))
                count += len(assets)
            content = json.dumps({"type": "FeatureCollection", "features": features},
                                 indent=2, ensure_ascii=False)
            return {"content": content, "filename": f"item_STAC_{stamp()}.json",
                    "message": f"{len(features)} Item(s)  |  {count} Asset(s)"}
        if kind == "hrefs":
            hrefs, seen = [], set()
            for it, keys in pairs:
                for k in keys:
                    aval = it["assets"][k]
                    href = aval.get("href", "")
                    if href and lacks_description(k, aval) and href not in seen:
                        seen.add(href)
                        hrefs.append(href)
            if not hrefs:
                raise ValueError("Keine ausgewählten Assets ohne Description.")
            return {"content": "\n".join(hrefs) + "\n",
                    "filename": f"asset_hrefs_ohne_description_{self.env}_{stamp()}.txt",
                    "message": f"{len(hrefs)} Asset-href(s)"}
        if kind == "download":
            blocks, count, large = [], 0, 0
            for it, keys in pairs:
                info = " ".join(v for v in (api.stac_item_year(it), api.stac_item_area(it)) if v)
                lines = [f"info: {info}",
                         f"item: {display_id(it['id'])}; {api.browser_url(self.env, it['id'], include_lang=False)}",
                         "asset: "]
                for k in keys:
                    lines.append(k)
                    lines.append(f"- {it['assets'][k].get('href', '')}")
                    count += 1
                    if self.is_large(it["id"], k):
                        lines.append(LARGE_ASSET_HINT)
                        large += 1
                blocks.append("\n".join(lines))
            extra = f" (davon {large} > 50GB)" if large else ""
            return {"content": "\n\n\n".join(blocks) + "\n",
                    "filename": f"download_links_{stamp()}.txt",
                    "message": f"{count} Asset-Link(s){extra}"}
        raise ValueError(f"Unbekannter Export: {kind}")

    # ── Download auf die Festplatte ──
    def run_download(self, job: Job, f: Dict, selection: List[str], folder: str) -> None:
        dest_dir = Path(folder).expanduser()
        if not dest_dir.is_absolute():
            raise ValueError("Bitte einen vollständigen Ordnerpfad angeben.")
        dest_dir.mkdir(parents=True, exist_ok=True)
        tasks = [(it["id"], k, it["assets"][k].get("href", ""))
                 for it, keys in self.selected_pairs(f, selection) for k in keys
                 if it["assets"][k].get("href")]
        if not tasks:
            raise ValueError("Keine Assets ausgewählt.")
        job.total = len(tasks)
        ok = err = skip = 0
        total_bytes = 0
        for iid, ak, href in tasks:
            if job.cancel.is_set():
                raise Cancelled()
            item_dir = dest_dir / sanitize_filename(iid)
            item_dir.mkdir(parents=True, exist_ok=True)
            fname = sanitize_filename(Path(urlparse(href).path).name or ak)
            dest_path = item_dir / fname
            if dest_path.exists():
                skip += 1
                self.add_log(f"[Download] {iid} / {ak}: bereits vorhanden – übersprungen")
                job.add({"id": f"{iid}::{ak}", "state": "skipped"})
                continue
            self.add_log(f"[Download] {iid} / {ak}  →  {dest_path}")
            tmp_path = dest_path.with_name(dest_path.name + ".part")

            def progress(downloaded, total, key=f"{iid}::{ak}"):
                if job.cancel.is_set():
                    raise Cancelled()
                job.current = {"id": key, "downloaded": downloaded, "total": total,
                               "text": f"{fmt_size(downloaded)} / {fmt_size(total)}" if total else fmt_size(downloaded)}

            result = api.download_asset(href, str(tmp_path), self.auth, progress_cb=progress)
            if result["ok"]:
                tmp_path.replace(dest_path)
                ok += 1
                total_bytes += result["bytes"]
                self.add_log(f"[Download] {iid} / {ak}: OK ({fmt_size(result['bytes'])})")
                job.add({"id": f"{iid}::{ak}", "state": "ok"})
            else:
                if tmp_path.exists():
                    tmp_path.unlink()
                if job.cancel.is_set():
                    raise Cancelled()
                err += 1
                self.add_log(f"[Download] {iid} / {ak}: FEHLER – {result['error']}")
                job.add({"id": f"{iid}::{ak}", "state": "error", "error": result["error"]})
        job.summary = (f"✓ {ok}  ✗ {err}  ⏭ {skip} übersprungen  |  {fmt_size(total_bytes)} geladen "
                       f"→ {dest_dir}")
        self.add_log(f"[Download] Fertig: {job.summary}")

    # ── Für "Im Globus anzeigen": Geometrie und Hrefs der Auswahl ──
    def globe_items(self, f: Dict, selection: List[str]) -> List[Dict]:
        out = []
        for it, keys in self.selected_pairs(f, selection)[:MAX_GLOBE_ITEMS]:
            out.append({
                "id": it["id"],
                "bbox": it.get("bbox"),
                "geometry": it.get("geometry"),
                "properties": {"datetime": it.get("properties", {}).get("datetime")},
                "assets": {k: {"href": it["assets"][k].get("href", ""),
                               "type": it["assets"][k].get("type", ""),
                               # Für das Register "Einzelphoto": Area, Kamera, Kommentar.
                               "description": it["assets"][k].get("description", "")} for k in keys},
            })
        return out

    def item_json(self, iid: str) -> Optional[Dict]:
        with self.lock:
            return next((it for it in self.items if it.get("id") == iid), None)


def choose_folder(initial: str) -> str:
    """Nativer Ordnerdialog (Tkinter) in einem eigenen Prozess – Tk mag keine
    Neben-Threads, und so bleibt die Brücke frei."""
    code = (
        "import sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True)\n"
        "path = filedialog.askdirectory(title='Zielordner für den STAC-Download wählen',"
        " initialdir=sys.argv[1], mustexist=False)\n"
        "sys.stdout.write(path or '')\n"
    )
    done = subprocess.run([sys.executable, "-c", code, initial], capture_output=True,
                          text=True, encoding="utf-8", timeout=900)
    return (done.stdout or "").strip().replace("/", os.sep)


# ─── HTTP ───────────────────────────────────────────────────────────────────

ORIGIN_RE = re.compile(r"^http://(127\.0\.0\.1|localhost)(:\d+)?$")


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, handler, token: str):
        super().__init__(address, handler)
        self.token = token
        port = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        self.state = MonitorState()


class Handler(BaseHTTPRequestHandler):
    server_version = "GEV-STAC-Bridge/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # Zugriffe nur im Debug-Log
        log.debug("%s - %s", self.address_string(), fmt % args)

    # ── Antworten ──
    def send_json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def fail(self, status: int, message: str) -> None:
        self.send_json(status, {"ok": False, "error": message})

    def guard(self) -> bool:
        server: BridgeServer = self.server  # type: ignore[assignment]
        token = self.headers.get("X-GEV-Bridge-Token", "")
        if server.token and not secrets.compare_digest(token, server.token):
            self.fail(HTTPStatus.FORBIDDEN, "Token fehlt oder falsch.")
            return False
        if self.headers.get("X-GEV-Request") != "1":
            self.fail(HTTPStatus.FORBIDDEN, "Header X-GEV-Request fehlt.")
            return False
        if self.headers.get("Host", "") not in server.allowed_hosts:
            self.fail(HTTPStatus.FORBIDDEN, "Unerwarteter Host.")
            return False
        origin = self.headers.get("Origin")
        if origin and not ORIGIN_RE.match(origin):
            self.fail(HTTPStatus.FORBIDDEN, "Fremde Herkunft.")
            return False
        return True

    def read_json(self) -> Dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY_BYTES:
            raise ValueError("Anfrage zu gross.")
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("JSON-Objekt erwartet.")
        return data

    def do_GET(self):
        if not self.guard():
            return
        url = urlparse(self.path)
        query = {k: v[-1] for k, v in parse_qs(url.query).items()}
        self.dispatch("GET", url.path, query)

    def do_POST(self):
        if not self.guard():
            return
        try:
            data = self.read_json()
        except (ValueError, UnicodeDecodeError) as exc:
            self.fail(HTTPStatus.BAD_REQUEST, f"Ungültige Anfrage: {exc}")
            return
        self.dispatch("POST", urlparse(self.path).path, data)

    def dispatch(self, method: str, path: str, data: Dict) -> None:
        state: MonitorState = self.server.state  # type: ignore[attr-defined]
        try:
            if method == "GET" and path == "/api/status":
                self.send_json(200, self.status(state))
                return
            if api is None:
                self.fail(HTTPStatus.SERVICE_UNAVAILABLE, IMPORT_ERROR or "STAC-Monitor fehlt.")
                return
            if method == "GET" and path == "/api/job":
                job = state.jobs.get(str(data.get("id", "")))
                if not job:
                    self.fail(HTTPStatus.NOT_FOUND, "Auftrag unbekannt.")
                    return
                self.send_json(200, {"ok": True, **job.snapshot(int(data.get("cursor") or 0))})
            elif method == "GET" and path == "/api/log":
                self.send_json(200, {"ok": True, **state.log_since(int(data.get("seq") or 0))})
            elif method == "GET" and path == "/api/item":
                item = state.item_json(str(data.get("id", "")))
                if item is None:
                    self.fail(HTTPStatus.NOT_FOUND, "Item nicht geladen.")
                else:
                    self.send_json(200, {"ok": True, "item": item})
            elif method == "POST" and path == "/api/load":
                # Immer die ganze Collection (die Items gelten für alle Register).
                job = state.start_load()
                self.send_json(200, {"ok": True, "job": job.id})
            elif method == "POST" and path == "/api/items":
                filters = state.parse_filters(data.get("filters") or {})
                self.send_json(200, {"ok": True, **state.present_items(filters)})
            elif method == "POST" and path == "/api/check":
                job = state.start_job("check", state.run_check, state.parse_filters(data.get("filters") or {}))
                self.send_json(200, {"ok": True, "job": job.id})
            elif method == "POST" and path == "/api/export":
                filters = state.parse_filters(data.get("filters") or {})
                result = state.export(str(data.get("kind", "")), filters, list(data.get("selection") or []))
                state.add_log(f"[Export] {result['filename']}: {result['message']}")
                self.send_json(200, {"ok": True, **result})
            elif method == "POST" and path == "/api/download":
                folder = str(data.get("folder") or "").strip()
                if not folder:
                    raise ValueError("Zielordner fehlt.")
                job = state.start_job("download", state.run_download,
                                      state.parse_filters(data.get("filters") or {}),
                                      list(data.get("selection") or []), folder)
                self.send_json(200, {"ok": True, "job": job.id})
            elif method == "POST" and path == "/api/cancel":
                job = state.jobs.get(str(data.get("id", "")))
                if job:
                    job.cancel.set()
                self.send_json(200, {"ok": True})
            elif method == "POST" and path == "/api/choose-folder":
                initial = str(data.get("initial") or default_folder())
                self.send_json(200, {"ok": True, "folder": choose_folder(initial)})
            elif method == "POST" and path == "/api/globe":
                filters = state.parse_filters(data.get("filters") or {})
                self.send_json(200, {"ok": True, "env": state.env,
                                     "items": state.globe_items(filters, list(data.get("selection") or []))})
            else:
                self.fail(HTTPStatus.NOT_FOUND, f"Unbekannter Pfad: {path}")
        except ValueError as exc:
            self.fail(HTTPStatus.BAD_REQUEST, str(exc))
        except Exception as exc:
            log.exception("Anfrage %s %s fehlgeschlagen", method, path)
            self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, f"{exc.__class__.__name__}: {exc}")

    @staticmethod
    def status(state: MonitorState) -> Dict:
        return {
            "ok": api is not None,
            "error": IMPORT_ERROR,
            "collection": api.COLLECTION_ID if api else None,
            "env": state.env,
            "itemsLoaded": len(state.items),
            **state.load_state(),
            "auftragstypen": [[label, prefix] for label, prefix in api.AUFTRAGSTYPEN.items()] if api else [],
            "extPresets": [[label, exts] for label, exts in api.EXT_PRESETS] if api else [],
            "defaultFolder": default_folder(),
            "collectionBrowser": api.browser_url(state.env) if api else None,
        }


def default_folder() -> str:
    return str(Path.home() / "Downloads" / "STAC-Monitor")


def main() -> int:
    parser = argparse.ArgumentParser(description="Lokale Brücke zum STAC-Monitor")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--debug", action="store_true")
    parser.add_argument("--no-preload", action="store_true",
                        help="ITEM-Liste nicht beim Start laden (erst beim Öffnen des Registers)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.debug else logging.INFO,
                        format="%(asctime)s [stac-bridge] %(message)s", datefmt="%H:%M:%S")
    token = os.environ.get("GEV_STAC_BRIDGE_TOKEN", "")
    if not token:
        log.warning("Kein GEV_STAC_BRIDGE_TOKEN gesetzt – nur für lokale Tests verwenden.")
    if IMPORT_ERROR:
        log.warning("%s", IMPORT_ERROR)
    try:
        server = BridgeServer((HOST, args.port), Handler, token)
    except OSError as exc:
        log.error("Port %d nicht verfügbar: %s", args.port, exc)
        return 1
    log.info("STAC-Brücke bereit auf http://%s:%d (Monitor: %s)", HOST, args.port, MONITOR_DIR)
    if api is not None and not args.no_preload:
        # ITEM-Liste gleich beim Start laden, parallel zum Browser, der die
        # 3D-Ansicht aufbaut: das Register findet die Items dann schon vor.
        server.state.add_log("[Laden] Vorladen beim Start …")
        server.state.start_load()
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
