r"""
Tell's Auge – Launcher für Windows (Mod der Open-Source-App God's Eye View).

Startet die Web-App in tells-eye-view/ (für Tell's Auge umgebaute Fassung von
https://github.com/bilawalsidhu/gods-eye-view) isoliert:

* Portables Node.js (Version fix, SHA-256-geprüft) unter ./runtime – keine
  systemweite Installation, keine Konflikte mit anderen Node-Versionen.
* Eigener npm-Cache unter ./runtime, NODE_OPTIONS/NODE_PATH des Systems werden
  für den Kindprozess entfernt.
* `npm ci` nur, wenn node_modules fehlt oder sich package-lock.json / die
  Node-Version geändert hat.
* Freien Port ab 4173 suchen, Server nur an 127.0.0.1 binden und ein neues
  Browserfenster öffnen, sobald der Server antwortet.

Nur Python-Standardbibliothek (Python >= 3.10).

Aufruf:  python main/main.py [--port 4173] [--no-browser] [--window] [--update] [--reinstall]
                             [--fresh] [--doctor]
         (üblich: Verknüpfung "Tell's Auge" bzw. bat\TellsAuge.bat)
"""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import logging
import os
import platform
import secrets
import shutil
import socket
import re
import subprocess
import threading
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser
import winreg
import zipfile
from ctypes import wintypes
from pathlib import Path

# --- Konfiguration ---------------------------------------------------------
# Node 24 LTS; >= 24.22.1 enthält die Sicherheitsfixes vom 21.10.2026,
# die das README des Repos verlangt.
NODE_VERSION = "24.22.2"
NODE_DIST_URL = f"https://nodejs.org/dist/v{NODE_VERSION}"
# Repo des ganzen Projekts (tells-eye-view/ ist darin ein normaler Ordner,
# kein eigenes Git-Repo mehr; das Original zu klonen gäbe die App ohne Mod).
PROJECT_URL = "https://github.com/LukasUrwyler-swisstopo/TellsAuge-gods-eye-view.git"
DEFAULT_PORT = 4173
HOST = "127.0.0.1"
READY_TIMEOUT_S = 180

# Projektordner TellsAuge/ (diese Datei liegt in TellsAuge/main/).
BASE_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BASE_DIR / "tells-eye-view"
OLD_REPO_DIR = BASE_DIR / "gods-eye-view"  # früherer Name des App-Ordners
RUNTIME_DIR = BASE_DIR / "runtime"
LOG_DIR = BASE_DIR / "logs"
INSTALL_STAMP = RUNTIME_DIR / "install.stamp"
# STAC-Monitor (eigenes Tool) und die lokale Brücke dazu (stac/stac_bridge.py)
STAC_MONITOR_DIR = BASE_DIR / "stac-monitor"
STAC_BRIDGE_SCRIPT = BASE_DIR / "stac" / "stac_bridge.py"
STAC_BRIDGE_PORT = 4290  # ausserhalb des Vite-Suchbereichs ab DEFAULT_PORT

# Titel des Browserfensters (tells-eye-view/index.html), mit beiden Apostrophen.
WINDOW_TITLE = re.compile(r"Tell['’]s Auge", re.IGNORECASE)

# Browser (Programmname), die `--new-window` kennen; Firefox hat eine eigene Schreibweise.
NEW_WINDOW_BROWSERS = {"msedge", "chrome", "brave", "vivaldi", "opera", "launcher", "chromium"}

log = logging.getLogger("gev-launcher")


class LauncherError(RuntimeError):
    """Erwarteter Fehler mit verständlicher Meldung (ohne Traceback)."""


# --- Hilfsfunktionen -------------------------------------------------------
def setup_logging() -> None:
    LOG_DIR.mkdir(exist_ok=True)
    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", "%H:%M:%S")
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(fmt)
    logfile = logging.FileHandler(LOG_DIR / "launcher.log", encoding="utf-8")
    logfile.setFormatter(fmt)
    log.addHandler(console)
    log.addHandler(logfile)
    log.setLevel(logging.INFO)


def node_arch() -> str:
    machine = platform.machine().lower()
    if machine in ("amd64", "x86_64"):
        return "x64"
    if machine in ("arm64", "aarch64"):
        return "arm64"
    raise LauncherError(f"Nicht unterstützte CPU-Architektur: {platform.machine()}")


def node_dir() -> Path:
    return RUNTIME_DIR / f"node-v{NODE_VERSION}-win-{node_arch()}"


def node_exe() -> Path:
    return node_dir() / "node.exe"


def npm_cli() -> Path:
    # npm direkt über node aufrufen statt npm.cmd -> keine Shell-Quoting-
    # Probleme mit Leerzeichen im Pfad ("Lukas Urwyler").
    return node_dir() / "node_modules" / "npm" / "bin" / "npm-cli.js"


def download(url: str, target: Path) -> None:
    log.info("Download %s", url)
    req = urllib.request.Request(url, headers={"User-Agent": "gev-launcher"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp, open(target, "wb") as fh:
            shutil.copyfileobj(resp, fh, length=1024 * 1024)
    except (urllib.error.URLError, OSError) as exc:
        raise LauncherError(f"Download fehlgeschlagen ({url}): {exc}") from exc


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def child_env(port: int | None = None) -> dict[str, str]:
    """Umgebung für Node/npm: portables Node zuerst im PATH, Störvariablen weg."""
    env = os.environ.copy()
    for var in ("NODE_OPTIONS", "NODE_PATH", "npm_config_prefix", "NPM_CONFIG_PREFIX"):
        env.pop(var, None)
    env["PATH"] = str(node_dir()) + os.pathsep + env.get("PATH", "")
    env["npm_config_cache"] = str(RUNTIME_DIR / "npm-cache")
    env["npm_config_update_notifier"] = "false"
    env["npm_config_fund"] = "false"
    env["npm_config_audit"] = "false"
    # Chrome für Puppeteer wird nur für QA-Tests gebraucht (wie Pinokio-Installer).
    env["PUPPETEER_SKIP_DOWNLOAD"] = "1"
    if port is not None:
        # "Projekt schliessen" darf den Server beenden (server/standalone/quit.js).
        env["GEV_LAUNCHER"] = "1"
        env["HOST"] = HOST
        env["PORT"] = str(port)
    return env


def run(cmd: list[str], cwd: Path, env: dict[str, str] | None = None) -> None:
    log.info("> %s", " ".join(str(c) for c in cmd))
    try:
        result = subprocess.run(cmd, cwd=cwd, env=env)
    except OSError as exc:
        raise LauncherError(f"Befehl konnte nicht gestartet werden: {exc}") from exc
    if result.returncode != 0:
        raise LauncherError(f"Befehl fehlgeschlagen (Exit-Code {result.returncode}).")


# --- Schritte --------------------------------------------------------------
def rename_app_folder() -> None:
    """App-Ordner vom früheren Namen gods-eye-view/ auf tells-eye-view/ umbenennen.

    Einmalig und in einem Schritt (ganz oder gar nicht). Ist der Ordner gesperrt
    (die App läuft noch, ein Terminal steht darin), startet die App vom alten Ort.
    """
    global REPO_DIR
    if REPO_DIR.exists() or not (OLD_REPO_DIR / "package.json").is_file():
        return
    try:
        OLD_REPO_DIR.rename(REPO_DIR)
        log.info("App-Ordner umbenannt: %s -> %s", OLD_REPO_DIR.name, REPO_DIR.name)
    except OSError as exc:
        log.warning(
            "App-Ordner %s ist gesperrt (%s) und behält vorerst seinen Namen. Tell's Auge und "
            "Terminals in diesem Ordner schliessen, dann neu starten.", OLD_REPO_DIR.name, exc,
        )
        REPO_DIR = OLD_REPO_DIR


def ensure_repo(update: bool) -> None:
    if not (REPO_DIR / "package.json").is_file():
        raise LauncherError(
            f"Die App fehlt in {REPO_DIR}. Das Projekt vollständig klonen: "
            f"git clone {PROJECT_URL} TellsAuge"
        )
    if not update:
        return
    git = shutil.which("git")
    if not git:
        raise LauncherError("--update benötigt git.")
    if not (BASE_DIR / ".git").exists():
        raise LauncherError(f"{BASE_DIR} ist kein Git-Klon; --update geht nur mit einem Klon von {PROJECT_URL}.")
    # Ganzes Projekt aktualisieren (App, Launcher, STAC-Monitor), nur vorwärts.
    log.info("Aktualisiere das Projekt (git pull --ff-only)")
    run([git, "pull", "--ff-only"], cwd=BASE_DIR)


def ensure_node() -> None:
    if node_exe().is_file() and npm_cli().is_file():
        return
    RUNTIME_DIR.mkdir(exist_ok=True)
    name = f"node-v{NODE_VERSION}-win-{node_arch()}"
    log.info("Installiere portables Node.js %s nach %s", NODE_VERSION, RUNTIME_DIR)

    with tempfile.TemporaryDirectory(dir=RUNTIME_DIR, prefix="tmp-node-", ignore_cleanup_errors=True) as tmp:
        tmp_dir = Path(tmp)
        zip_path = tmp_dir / f"{name}.zip"
        sums_path = tmp_dir / "SHASUMS256.txt"
        download(f"{NODE_DIST_URL}/{name}.zip", zip_path)
        download(f"{NODE_DIST_URL}/SHASUMS256.txt", sums_path)

        # Integrität gegen die offizielle Prüfsummenliste von nodejs.org prüfen
        expected = None
        for line in sums_path.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) == 2 and parts[1] == f"{name}.zip":
                expected = parts[0]
        if not expected:
            raise LauncherError(f"Keine Prüfsumme für {name}.zip gefunden.")
        actual = sha256_of(zip_path)
        if actual != expected:
            raise LauncherError(f"SHA-256 stimmt nicht: {actual} != {expected}")
        log.info("SHA-256 OK")

        try:
            with zipfile.ZipFile(zip_path) as zf:
                zf.extractall(tmp_dir)
        except (zipfile.BadZipFile, OSError) as exc:
            raise LauncherError(f"Entpacken fehlgeschlagen: {exc}") from exc
        if node_dir().exists():
            shutil.rmtree(node_dir())
        move_dir_with_retry(tmp_dir / name, node_dir())

    log.info("Node.js %s bereit", NODE_VERSION)


def move_dir_with_retry(src: Path, dst: Path, attempts: int = 10) -> None:
    """Ordner verschieben; Virenscanner sperren frisch entpackte .exe oft kurz."""
    for i in range(attempts):
        try:
            src.rename(dst)
            return
        except PermissionError:
            time.sleep(1 + i * 0.5)
    # Fallback: kopieren statt umbenennen (Quelle räumt TemporaryDirectory auf)
    log.info("Umbenennen gesperrt – kopiere stattdessen")
    shutil.copytree(src, dst)


def install_fingerprint() -> str:
    lock = REPO_DIR / "package-lock.json"
    return f"node={NODE_VERSION};lock={sha256_of(lock)}"


def ensure_shortcut() -> None:
    """
    Verknüpfung "Tell's Auge" beim ersten Start und nach dem Verschieben des Ordners
    anlegen. Sie speichert absolute Pfade und liegt darum nicht im Repo. Der gemerkte Ort
    sorgt dafür, dass eine absichtlich gelöschte Verknüpfung weg bleibt.
    """
    marker = RUNTIME_DIR / "shortcut-place.txt"
    project = str(REPO_DIR.parent)
    try:
        if marker.exists() and marker.read_text(encoding="utf-8") == project:
            return
        script = REPO_DIR / "scripts" / "build-tell-logo.py"
        subprocess.run([sys.executable, str(script), "--shortcut"], check=True, capture_output=True, timeout=90)
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(project, encoding="utf-8")
        log.info("Verknüpfung \"Tell's Auge\" im Projektordner angelegt")
    except (OSError, subprocess.SubprocessError) as exc:
        log.warning("Verknüpfung nicht angelegt (%s) – bat\\Verknuepfung-erneuern.bat holt es nach.", exc)


def ensure_dependencies(force: bool) -> None:
    fingerprint = install_fingerprint()
    stamp = INSTALL_STAMP.read_text(encoding="utf-8").strip() if INSTALL_STAMP.is_file() else ""
    has_modules = (REPO_DIR / "node_modules" / "vite" / "bin" / "vite.js").is_file()
    if has_modules and stamp == fingerprint and not force:
        return
    log.info("Installiere Abhängigkeiten (npm ci) – das dauert beim ersten Mal einige Minuten …")
    run([str(node_exe()), str(npm_cli()), "ci"], cwd=REPO_DIR, env=child_env())
    INSTALL_STAMP.write_text(fingerprint, encoding="utf-8")


def clear_vite_cache() -> None:
    cache = REPO_DIR / "node_modules" / ".vite"
    if cache.exists():
        log.info("Lösche Vite-Cache %s", cache)
        shutil.rmtree(cache, ignore_errors=True)


def find_free_port(start: int, attempts: int = 50) -> int:
    for port in range(start, start + attempts):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((HOST, port))
                return port
            except OSError:
                log.info("Port %d belegt – versuche nächsten", port)
    raise LauncherError(f"Kein freier Port zwischen {start} und {start + attempts - 1}.")


def wait_until_ready(proc: subprocess.Popen, url: str) -> bool:
    deadline = time.monotonic() + READY_TIMEOUT_S
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(url, timeout=3) as resp:
                if resp.status < 500:
                    return True
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(1)
    return False


def stop_process_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    log.info("Beende Server (PID %d) …", proc.pid)
    # taskkill /T beendet auch Kindprozesse (esbuild etc.)
    subprocess.run(
        ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


def start_stac_bridge() -> tuple[subprocess.Popen | None, dict[str, str]]:
    """STAC-Monitor-Brücke (stac_bridge.py) starten, falls der Monitor da ist.

    Gibt den Prozess und die Variablen für Vite zurück (Port + Token). Der
    Token geht nur an Brücke und Vite-Proxy, nie in den Browser. Die Brücke
    lädt sofort die ITEM-Liste (parallel zum Browser). Ohne Brücke läuft die
    App normal; das Register "STAC - Item/Asset" meldet es dann.
    """
    script = STAC_BRIDGE_SCRIPT
    if not script.is_file() or not STAC_MONITOR_DIR.is_dir():
        log.info("STAC-Monitor nicht gefunden – Register 'STAC - Item/Asset' ohne Brücke.")
        return None, {}
    try:
        port = find_free_port(STAC_BRIDGE_PORT)
    except LauncherError as exc:
        log.warning("STAC-Brücke: %s", exc)
        return None, {}
    token = secrets.token_urlsafe(32)
    env = os.environ.copy()
    env["GEV_STAC_BRIDGE_TOKEN"] = token
    env["GEV_STAC_MONITOR_DIR"] = str(STAC_MONITOR_DIR)
    try:
        proc = subprocess.Popen([sys.executable, str(script), "--port", str(port)], cwd=BASE_DIR, env=env)
    except OSError as exc:
        log.warning("STAC-Brücke nicht gestartet: %s", exc)
        return None, {}
    log.info("STAC-Brücke auf http://%s:%d (nur lokal)", HOST, port)
    return proc, {"GEV_STAC_BRIDGE_PORT": str(port), "GEV_STAC_BRIDGE_TOKEN": token}


def default_browser() -> Path | None:
    """Programmdatei des Standardbrowsers, sonst ein installierter Browser (Registry, nur gelesen).

    Der eingetragene Standard kann ins Leere zeigen, z.B. wenn Edge deinstalliert ist.
    """
    def read(root: int, path: str, name: str = "") -> str:
        try:
            with winreg.OpenKey(root, path) as key:
                return str(winreg.QueryValueEx(key, name)[0])
        except OSError:
            return ""

    windows = r"Software\Microsoft\Windows"
    prog_id = read(winreg.HKEY_CURRENT_USER, rf"{windows}\Shell\Associations\UrlAssociations\http\UserChoice", "ProgId")
    commands = [read(winreg.HKEY_CLASSES_ROOT, rf"{prog_id}\shell\open\command")] if prog_id else []
    for name in ("chrome", "msedge", "firefox", "brave"):
        for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            commands.append(read(root, rf"{windows}\CurrentVersion\App Paths\{name}.exe"))
    for command in commands:
        match = re.match(r'\s*"?([^"]+?\.exe)', command, re.IGNORECASE)
        exe = Path(os.path.expandvars(match.group(1))) if match else None
        if exe and exe.is_file():
            return exe
    return None


def open_browser_window(url: str) -> None:
    """Tell's Auge in einem neuen Browserfenster öffnen, nie als Tab eines offenen.

    `webbrowser.open` übergibt die Adresse unter Windows nur dem System, und
    der Browser macht daraus einen Tab. Darum den Standardbrowser direkt starten.
    """
    exe = default_browser()
    name = exe.stem.lower() if exe else ""
    flag = "-new-window" if name == "firefox" else "--new-window" if name in NEW_WINDOW_BROWSERS else None
    if exe and flag:
        try:
            subprocess.Popen([str(exe), flag, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            log.info("Neues Browserfenster: %s", exe.name)
            return
        except OSError as exc:
            log.warning("%s nicht gestartet (%s) – Standardweg.", exe.name, exc)
    webbrowser.open(url, new=1)


def enter_fullscreen(timeout_s: float = 30.0) -> bool:
    """Das Browserfenster von Tell's Auge in den Vollbildmodus schalten (F11).

    Eine Webseite darf das nicht selbst, und --start-fullscreen wirkt nicht,
    wenn der Browser schon läuft. Darum die Taste F11 – nur, wenn das Fenster
    von Tell's Auge vorne ist und noch nicht den ganzen Bildschirm füllt.
    """
    user32 = ctypes.WinDLL("user32")
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    user32.MonitorFromWindow.restype = wintypes.HMONITOR
    user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.c_void_p]

    class MonitorInfo(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]

    def text(func, hwnd) -> str:
        buffer = ctypes.create_unicode_buffer(512)
        func(hwnd, buffer, 512)
        return buffer.value

    def is_app(hwnd) -> bool:
        # Chrome/Edge bzw. Firefox; das Konsolenfenster heisst auch "Tell's Auge".
        return bool(hwnd) and text(user32.GetClassNameW, hwnd) in ("Chrome_WidgetWin_1", "MozillaWindowClass") and WINDOW_TITLE.search(text(user32.GetWindowTextW, hwnd)) is not None

    def is_full(hwnd) -> bool:
        rect = wintypes.RECT()
        info = MonitorInfo(cbSize=ctypes.sizeof(MonitorInfo))
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        user32.GetMonitorInfoW(user32.MonitorFromWindow(hwnd, 2), ctypes.byref(info))
        m = info.rcMonitor
        return (rect.left, rect.top, rect.right, rect.bottom) == (m.left, m.top, m.right, m.bottom)

    try:
        end = time.monotonic() + timeout_s
        while time.monotonic() < end:
            hwnd = user32.GetForegroundWindow()
            if is_app(hwnd):
                time.sleep(0.6)  # das Fenster fertig aufgehen lassen
                if user32.GetForegroundWindow() != hwnd:
                    continue
                if not is_full(hwnd):
                    vk_f11, key_up = 0x7A, 0x0002
                    user32.keybd_event(vk_f11, 0, 0, 0)
                    user32.keybd_event(vk_f11, 0, key_up, 0)
                log.info("Vollbildmodus (F11 beendet ihn).")
                return True
            time.sleep(0.25)
        log.info("Vollbildmodus: Browserfenster nicht im Vordergrund – F11 von Hand drücken.")
    except OSError as exc:
        log.warning("Vollbildmodus nicht möglich: %s", exc)
    return False


def start_server(start_port: int, open_browser: bool, fullscreen: bool = True) -> int:
    port = find_free_port(start_port)
    url = f"http://{HOST}:{port}/"
    vite = REPO_DIR / "node_modules" / "vite" / "bin" / "vite.js"
    cmd = [str(node_exe()), str(vite), "--host", HOST, "--port", str(port), "--strictPort"]
    bridge, bridge_env = start_stac_bridge()
    log.info("Starte Tell's Auge auf %s", url)
    try:
        proc = subprocess.Popen(cmd, cwd=REPO_DIR, env={**child_env(port), **bridge_env})
    except OSError as exc:
        if bridge:
            stop_process_tree(bridge)
        raise LauncherError(f"Server konnte nicht gestartet werden: {exc}") from exc

    try:
        if wait_until_ready(proc, url):
            log.info("Bereit: %s  (Beenden mit Ctrl+C)", url)
            if open_browser:
                open_browser_window(url)
                if fullscreen:
                    threading.Thread(target=enter_fullscreen, daemon=True).start()
        elif proc.poll() is None:
            log.warning("Server antwortet nach %ds noch nicht – läuft weiter.", READY_TIMEOUT_S)
        return proc.wait()
    except KeyboardInterrupt:
        return 0
    finally:
        stop_process_tree(proc)
        if bridge:
            stop_process_tree(bridge)


# --- Einstieg --------------------------------------------------------------
def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Tell's Auge starten")
    p.add_argument("--port", type=int, default=DEFAULT_PORT, help="Startport (Default 4173)")
    p.add_argument("--no-browser", action="store_true", help="Browser nicht automatisch öffnen")
    p.add_argument("--window", action="store_true", help="Im Fenster statt im Vollbildmodus (F11) starten")
    p.add_argument("--update", action="store_true", help="Projekt per git pull aktualisieren (nur vorwärts)")
    p.add_argument("--reinstall", action="store_true", help="npm ci erzwingen")
    p.add_argument("--fresh", action="store_true", help="Vite-Cache vor dem Start löschen")
    p.add_argument("--doctor", action="store_true", help="Setup-Diagnose des Repos ausführen und beenden")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    setup_logging()
    if os.name != "nt":
        log.error("Dieser Launcher ist für Windows gebaut.")
        return 1
    try:
        rename_app_folder()
        ensure_repo(args.update)
        ensure_node()
        ensure_dependencies(force=args.reinstall)
        ensure_shortcut()
        if args.doctor:
            run([str(node_exe()), "scripts/setup-doctor.mjs"], cwd=REPO_DIR, env=child_env())
            return 0
        if args.fresh:
            clear_vite_cache()
        return start_server(args.port, open_browser=not args.no_browser, fullscreen=not args.window)
    except LauncherError as exc:
        log.error("%s", exc)
        return 1
    except OSError as exc:
        log.error("Dateisystem-/Netzwerkfehler: %s", exc)
        return 1
    except KeyboardInterrupt:
        log.info("Abgebrochen.")
        return 130


if __name__ == "__main__":
    sys.exit(main())
