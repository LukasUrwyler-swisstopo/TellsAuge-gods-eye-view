# Tell’s Auge – lokaler Launcher (Windows)

Startet die Open-Source-App [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view)
(3D-Globus mit Live-Flugzeugen, Schiffen, Satelliten, Erdbeben, Kameras u. a.)
auf diesem Rechner. Dafür braucht es keine systemweite Node.js-Installation, und
anderer Software kommt der Launcher nicht in die Quere.

---

## Schnellstart

1. Doppelklick auf die Verknüpfung **`Tell's Auge`** im Projektordner (oder auf `bat\TellsAuge.bat`)
2. Der Browser öffnet sich auf **http://127.0.0.1:4173**
3. Beenden: **Ctrl+C** im Konsolenfenster (die Rückfrage «Batchvorgang abbrechen (J/N)?» mit **J**
   beantworten) oder das Fenster einfach schliessen.

Der erste Start dauert 1–2 Minuten (Download von Node.js und den Paketen), danach
startet die App in wenigen Sekunden.

### Erste Schritte in der App

Die App startet in der Ansicht **Tell’s Auge**: Layout ArcGIS Pro, Basemap
Google 3D, alle Layer aus, links das Contents Pane mit zugeklappten Gruppen, die Kamera
fliegt zum Bundeshaus in Bern. Das gilt
einmal je Browser-Sitzung. Ein Neuladen behält die eigene Layer-Wahl, ein Share-Link
seinen Zustand. `?welcome=0` startet ohne, `?welcome=1` wendet die Ansicht erneut an.
Andere Ansichten und Darstellungsstile (CRT, NVG, FLIR, Anime, Noir) gibt es nicht mehr.
Der Globus zeigt immer den Stil «Normal».

Basemap-Automatik: Sobald ein Layer der Gruppe *Schweiz › swisstopo* an ist, wechselt die
Basemap auf **swisstopo 3D** (sofern die Kamera über der Schweiz ist); sind alle aus, zurück
auf Google 3D. Punktwolken schalten zusätzlich **Dark Canvas** ein. Was du von Hand wählst,
setzt nur die Hand wieder zurück. Die Orthofotos (DOP, Quick-DOP) haben den Umschalter
**Anzeige: RGB | NRG**; NRG zeigt 4-Band-Mosaike (RGBN, ab 2026) als Falschfarben-Infrarot.

Gute Einstiege:

- **Flights** (Datenebenen › World › Bewegung) einschalten und ein Flugzeug anklicken: Die Kamera folgt ihm,
  und eine Karte mit den Live-Daten erscheint. Mit **COCKPIT** fliegst du mit.
- **Satellites** einschalten und die ISS anklicken.
- **Cameras** einschalten: Die öffentlichen Kamerabilder werden in die 3D-Szene projiziert.
- **Reset Globe** bringt dich zurück zur Gesamtansicht.

| Taste | Funktion |
|---|---|
| `H` | HUD ein/aus |
| `D` | Objekterkennung ein/aus |
| `C` | CCTV-Kameras |
| `` ` `` | Bildrate anzeigen |
| `Esc` | Verlassen / zurück |

## Voraussetzungen

| Was | Wozu |
|---|---|
| Windows 10/11, x64 oder ARM64 | Der Launcher ist nur für Windows gebaut |
| Python ≥ 3.10 | Führt `main/main.py` aus. Es wird nur die Standardbibliothek gebraucht, das System-Python genügt (kein GDAL/OSGeo4W nötig) |
| Git | Nur für den Erst-Klon (falls `gods-eye-view/` fehlt) und für `--update` |
| Internet | Beim ersten Start und für die Live-Daten der App |
| Browser mit WebGL 2 und Hardwarebeschleunigung | Chrome, Edge oder Firefox |

Node.js muss **nicht** installiert sein, der Launcher bringt es selbst mit.

---

## Optionen

Die Optionen lassen sich an die Batch-Datei oder direkt an `main/main.py` anhängen:

```bat
bat\TellsAuge.bat --update
python main/main.py --port 5000 --no-browser
```

| Option | Wirkung | Wann verwenden |
|---|---|---|
| *(keine)* | Normaler Start | Im Alltag |
| `--update` | Holt die neuste Version des Repos (`git pull --ff-only`). Neue Pakete werden danach automatisch installiert | Regelmässig, z. B. monatlich. Laut Original-README bleiben in alten Versionen die Ebenen *Traffic*, *Mapped Installations* und *ALPR* leer |
| `--fresh` | Löscht den Vite-Cache (`node_modules/.vite`) vor dem Start | Wenn die Seite nach einem Update weiss bleibt oder Fehler zeigt |
| `--reinstall` | Installiert alle Pakete neu (`npm ci`) | Wenn eine Installation abgebrochen wurde oder Pakete beschädigt sind |
| `--port N` | Sucht ab Port `N` statt ab 4173 nach einem freien Port | Wenn 4173 dauerhaft von anderer Software belegt ist |
| `--no-browser` | Öffnet den Browser nicht automatisch | Wenn der Tab schon offen ist oder ein anderer Browser verwendet wird |
| `--doctor` | Führt die Setup-Diagnose des Repos aus (Node/npm, Pakete, konfigurierte API-Keys) und beendet danach | Zur Kontrolle, ob alles korrekt eingerichtet ist |
| `-h`, `--help` | Zeigt die Hilfe an | |

Optionen lassen sich kombinieren, z. B. `bat\TellsAuge.bat --update --fresh`.

---

## Was beim Start passiert

1. **Repo prüfen:** Fehlt `gods-eye-view/`, wird es geklont. Mit `--update` wird es aktualisiert.
2. **Node.js prüfen:** Fehlt das portable Node.js 24 LTS in `runtime/`, wird es von
   [nodejs.org](https://nodejs.org/dist/) geladen. Vor dem Entpacken wird die Datei anhand
   der offiziellen Liste `SHASUMS256.txt` geprüft (SHA-256).
3. **Pakete prüfen:** `npm ci` läuft nur, wenn `node_modules` fehlt oder sich
   `package-lock.json` bzw. die Node-Version geändert hat. Der Stand wird in
   `runtime/install.stamp` vermerkt.
4. **Port suchen:** Ab 4173 wird der erste freie Port genommen.
5. **STAC-Brücke starten** (nur wenn `stac-monitor/` da ist): `stac/stac_bridge.py` läuft mit
   demselben Python wie der Launcher auf `127.0.0.1`, ab Port 4290. Sie nutzt
   `stac-monitor/api/stac_api.py` und braucht das Paket `requests`
   (`py -3 -m pip install requests`). Der Vite-Server leitet `/stac-bridge` mit einem
   zufälligen Token dorthin weiter. Zugangsdaten braucht es keine (die STAC-API ist
   zum Lesen öffentlich); der Firmenproxy steht in `stac-monitor/api/stac_api.py`.
   Ohne Brücke läuft die App normal, nur das Register **STAC-Monitor** meldet, dass
   sie fehlt.
6. **Server starten:** Der Vite-Server bindet nur an `127.0.0.1`. Sobald er antwortet,
   öffnet sich der Browser.

### So vermeidet der Launcher Konflikte

- **Node.js:** Liegt portabel in `runtime/`. Es wird nichts installiert und kein PATH verändert,
  nur der Server-Prozess sieht diese Version.
- **Systemvariablen:** `NODE_OPTIONS`, `NODE_PATH` und ein globales `npm_config_prefix`
  werden für den Server ausgeblendet.
- **npm-Cache:** npm verwendet einen eigenen Cache in `runtime/npm-cache`.
- **Puppeteer:** Der Download eines Chrome-Browsers für Puppeteer ist ausgeschaltet
  (`PUPPETEER_SKIP_DOWNLOAD=1`), wie beim offiziellen Pinokio-Installer. Er wird nur
  für die QA-Tests des Repos gebraucht.
- **Beenden:** Der ganze Prozessbaum (Node, esbuild) wird beendet. Es bleiben keine Prozesse im Hintergrund.

---

## Ordnerstruktur

```
TellsAuge/
├─ Tell's Auge            Verknüpfung: Start per Doppelklick (Icon aus ico/)
├─ README.md              diese Datei
├─ bat/TellsAuge.bat      Startskript (ruft main/main.py)
├─ ico/TellsAuge.ico      Icon der Verknüpfung
├─ main/main.py           Launcher (Konfiguration oben in der Datei)
├─ stac/stac_bridge.py    lokale Brücke zum STAC-Monitor (startet main.py mit)
├─ stac-monitor/          STAC-Monitor (eigenes Tool)
├─ gods-eye-view/         Original-Repo (eigenes Git-Repo, nicht verändert)
│  ├─ node_modules/       installierte Pakete
│  └─ .env                deine API-Keys (entsteht erst beim Speichern, Git ignoriert sie)
├─ runtime/
│  ├─ node-v24.x-win-x64/ portables Node.js
│  ├─ npm-cache/          npm-Download-Cache (darf gelöscht werden)
│  └─ install.stamp       Merker für «Pakete aktuell»
└─ logs/launcher.log      Meldungen des Launchers
```

**Speicherbedarf:** total rund 1 GB (Repo inkl. Git-Historie ≈ 350 MB,
`node_modules` ≈ 420 MB, `runtime` ≈ 200 MB). `runtime/npm-cache` (≈ 100 MB) kann
gelöscht werden. Er wird nur gebraucht, wenn die Pakete neu installiert werden.

---

## API-Keys (optional)

Die App läuft **ohne Keys**, u. a. mit Esri-Satellitenbild, Flügen (OpenSky anonym),
Satelliten, Erdbeben, Wetter, öffentlichen Kameras und Raketenstarts. Weitere Keys
schalten zusätzliche Funktionen frei:

| Key | Schaltet frei | Kosten | Bezug |
|---|---|---|---|
| **Cesium ion** | Google Photorealistic 3D, Welt-Terrain | gratis (Community-Plan, nur privat/nicht-kommerziell, Kontingente) | [cesium.com/ion](https://cesium.com/ion) |
| **Google Maps** | Photorealistic 3D direkt, Ortssuche, Street View | nutzungsabhängig, Abrechnung muss aktiviert sein | [Google Cloud Console](https://console.cloud.google.com/) |
| **OpenAI** | Sprachsteuerung, KI-Zusammenfassung | nutzungsabhängig (Kostenanzeige in der App, Sperre bei $5) | [platform.openai.com](https://platform.openai.com) |
| **AISStream** | Live-Schiffe | gratis | [aisstream.io](https://aisstream.io) |
| **NASA FIRMS** | Aktive Brände | gratis | [firms.modaps.eosdis.nasa.gov](https://firms.modaps.eosdis.nasa.gov/api/map_key/) |
| **TomTom** | Live-Verkehrsfluss | gratis (Kontingent) | [my.tomtom.com](https://my.tomtom.com/keys) |
| **Mapillary** | Street-Level-Fotos | gratis | [mapillary.com/dashboard/developers](https://www.mapillary.com/dashboard/developers) |
| **OpenSky** | Mehr Flug-Abfragen | gratis | [opensky-network.org](https://opensky-network.org) |

Gemini kann statt OpenAI als KI-Anbieter gewählt werden (`GEMINI_API_KEY`).

**Keys eintragen:** In der App unten rechts auf **POWER UP** klicken, Key einfügen und
mit **SAVE KEYS** speichern. Die App startet danach neu. Ist der Chip ausgeblendet,
öffnet `http://127.0.0.1:4173/?setup=1` dasselbe Fenster.

- Die Keys landen im Klartext in `gods-eye-view/.env`. Git ignoriert diese Datei.
  Alle möglichen Variablen stehen in `gods-eye-view/.env.example`.
- Die Keys für **Google Maps** und **Cesium ion** sieht der Browser. Schränke sie beim
  Anbieter ein, z. B. auf die URL `http://127.0.0.1:4173`, und setze für Google ein Budget-Limit.
  Anleitung: [`gods-eye-view/SECURITY.md`](gods-eye-view/SECURITY.md).
- Mit `bat\TellsAuge.bat --doctor` siehst du, welche Keys erkannt werden. Die Werte selbst
  werden dabei nicht angezeigt.

---

## Updates

**App aktualisieren:** `bat\TellsAuge.bat --update`. Bei Problemen danach zusätzlich `--fresh`.

**Node.js aktualisieren:**
1. Die neuste 24er-Version auf [nodejs.org/dist](https://nodejs.org/dist/) nachschlagen.
2. In `main/main.py` die Konstante `NODE_VERSION` anpassen.
3. Neu starten: Der Launcher lädt die neue Version und installiert die Pakete neu.
4. Den alten Ordner `runtime/node-v<alt>-win-x64` von Hand löschen.

Das Repo verlangt Node **24.x (≥ 24.14) oder 26.x**, Node 25 ist veraltet
(siehe `engines` in `gods-eye-view/package.json`). Ab 24.22.1 sind die
Sicherheitsfixes vom 21.10.2026 enthalten.

---

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| Fenster schliesst sofort / «Python nicht gefunden» | Python ≥ 3.10 installieren. Die Batch-Datei versucht zuerst `py -3`, dann `python` |
| «Port 4173 belegt – versuche nächsten» | Kein Fehler, der Launcher nimmt automatisch 4174 usw. Die Einstellungen im Browser (z. B. KI-Anbieter) gelten aber pro Port |
| Seite bleibt weiss / Fehler nach Update | `--fresh`, im Browser **Ctrl+F5** |
| Ebenen *Traffic*, *Installations*, *ALPR* leer | `--update` |
| Globus ruckelt stark | Hardwarebeschleunigung im Browser aktivieren (Chrome/Edge: `chrome://gpu` bzw. `edge://gpu` prüfen) |
| «Zugriff verweigert» beim ersten Start | Der Virenscanner sperrt die frisch entpackte `node.exe` kurz. Der Launcher versucht es automatisch erneut, sonst einfach nochmals starten |
| `npm ci` schlägt fehl | Internetverbindung prüfen, dann `--reinstall`. Hinter einem Firmen-Proxy vorher die Umgebungsvariable `HTTPS_PROXY` setzen |
| «Server antwortet nach 180 s noch nicht» | Ausgabe im Konsolenfenster prüfen, der Server läuft weiter. Meldungen des Launchers stehen in `logs/launcher.log` |
| Alles zurücksetzen | `runtime/` und `gods-eye-view/node_modules/` löschen. Der nächste Start installiert alles neu, die Keys in `.env` bleiben erhalten |
| Register STAC-Monitor: «Die STAC-Brücke läuft nicht» | App über die Verknüpfung `Tell's Auge` bzw. `bat\TellsAuge.bat` starten (nicht `npm run dev`); fehlt `requests`, meldet es das Register mit dem Installationsbefehl |

---

## Sicherheit und Netzwerk

- Der Server ist nur auf **diesem Rechner** erreichbar (`127.0.0.1`). Das ist gewollt,
  denn der Server leitet Anfragen mit deinen API-Keys an die Anbieter weiter.
- Andere Geräte im Netz (LAN) sieht der Launcher bewusst nicht vor. Wer das trotzdem will:
  Laut Original-README kann jeder im Netz deine Keys mitbenutzen, und das Fenster
  *Provider Settings* wird dann gesperrt. Vorher unbedingt
  [`SECURITY.md`](gods-eye-view/SECURITY.md) lesen.

## Deinstallation

Den Ordner `TellsAuge/` löschen, das ist alles. Ausserhalb wurde nichts installiert und
nichts in der Registry verändert. Im Browser bleiben höchstens Website-Daten für
`127.0.0.1:4173` zurück. Diese lassen sich in den Browser-Einstellungen löschen.

---

## Hintergrund und Grenzen

- **Technik:** Vue 3 und Pinia (Oberfläche), [CesiumJS](https://cesium.com/platform/cesiumjs/)
  (Globus), Vite (Dev-Server). Cesium rechnet auf dem WGS84-Ellipsoid mit erdfesten
  kartesischen Koordinaten (ECEF, vgl. EPSG:4978). Das Gebäudemodell kommt über
  [3D Tiles](https://www.ogc.org/standards/3dtiles/), einen OGC Community Standard.
  Eigene Schweizer Daten in LV95 (EPSG:2056) müssen für Cesium nach WGS84 transformiert werden.
- **Datenqualität:** Die App zeigt öffentliche Daten und Daten von Drittanbietern.
  Sie können verzögert, unvollständig, modelliert oder falsch sein. Die App ist **nicht** für
  Navigation, Notfälle oder andere sicherheitskritische Zwecke gedacht
  (Hinweis im Original-README).
- **Lizenz:** Der App-Code steht unter der MIT-Lizenz
  ([`LICENSE`](gods-eye-view/LICENSE)). Für die einzelnen Datenquellen gelten eigene
  Bedingungen ([`DATA_SOURCES.md`](gods-eye-view/DATA_SOURCES.md)).

## Weiterführend

- Original-README mit Funktionsübersicht, Tastatur- und Sprachbefehlen: [`gods-eye-view/README.md`](gods-eye-view/README.md)
- Aktueller technischer Stand: [`gods-eye-view/docs/CURRENT-STATE.md`](gods-eye-view/docs/CURRENT-STATE.md)
- Sicherheitsmodell: [`gods-eye-view/SECURITY.md`](gods-eye-view/SECURITY.md)
- Projekt auf GitHub: <https://github.com/bilawalsidhu/gods-eye-view>
