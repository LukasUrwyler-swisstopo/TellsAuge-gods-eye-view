# Tell’s Auge

**Fernerkundung und Geoprocessing mit STAC-Assets, direkt im Browser. Optimiert für die
Spezialbefliegungen von swisstopo.**

Wie viel Eis hat ein Gletscher seit 2016 verloren? Wo hat ein Murgang Material abgetragen, wo
abgelagert? Die Daten dafür sind öffentlich: Orthofotos, Oberflächenmodelle und Punktwolken
liegen als STAC-Assets in der Cloud. Tell’s Auge macht sie ohne Umweg nutzbar. Gebiet
wählen, Layer einschalten, durch die Jahre gehen, rechnen, exportieren.

Heruntergeladen wird dafür nichts: Die App liest aus den Cloud-Formaten COG und COPC nur die
Teile, die es für Ansicht und Rechnung braucht. Resultate entstehen lokal auf dem eigenen
Rechner und lassen sich mit Metadaten für QGIS und andere GIS exportieren.

**Wofür Tell’s Auge gedacht ist**

| Anwendung | Beispiel |
|---|---|
| **Gletscher und Kryosphäre** | Höhen- und Volumenänderung zwischen zwei GLAMOS-Befliegungen, Höhenprofil über alle Jahre |
| **Naturereignisse** | Rapid-Mapping-Daten nach Murgang oder Bergsturz sichten, Abtrag und Ablagerung abschätzen |
| **Geländeanalyse** | Hillshade, Neigung, Exposition, Höhenlinien und Zonenstatistik aus Höhenrastern |
| **Punktwolken** | COPC rastern, Dichte und Klassen auswerten, Querprofile schneiden |
| **Datenkontrolle** | Items und Assets einer STAC-Collection suchen, prüfen und vergleichen |

**Für wen:** Fachleute aus Geomatik, Fernerkundung, Glaziologie und Naturgefahren sowie alle,
die Schweizer Befliegungsdaten ansehen und auswerten wollen, ohne zuerst Gigabytes
herunterzuladen.

**Besonders abgestimmt** ist die App auf die STAC-Collection
`ch.swisstopo.spezialbefliegungen` mit den Aufträgen **GLAMOS** (Gletscher) und **Rapid
Mapping** (Ereignisse): eigene Layer je Produkt, eine Zeitachse über alle Befliegungen und
LV95 / LN02 als Bezugssysteme. Weitere STAC-Kataloge und eigene Dateien lassen sich
dazuladen und mit denselben Werkzeugen auswerten.

> **Ein Mod von God's Eye View.** Tell’s Auge baut auf dem Open-Source-Projekt
> [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) von Bilawal Sidhu auf
> (MIT-Lizenz, Basis: Upstream-Stand `c733e4d2a`). Neu sind die STAC-Anbindung, die
> Geoverarbeitung, die Schweizer Bezugssysteme und eine Oberfläche im Stil von ArcGIS Pro.
> Die [Original-Funktionen](#original-funktionen-von-gods-eye-view) (Live-Flüge, Satelliten,
> Kameras …) sind weiterhin da, aber Nebensache.

<img width="2542" height="1267" alt="image" src="https://github.com/user-attachments/assets/606613bc-8043-481f-9dc8-70fde0ecf0a1" />
Abbildung 1: "Silvretta" DOPmosaik RGBN 8BIT, STAC-Asset (COGTIFF)

<img width="2536" height="1264" alt="image" src="https://github.com/user-attachments/assets/7ee09229-636f-45d6-ad83-ffefe1f14b97" />
Abbildung 2: Höhenprofil bei "Silvretta" 2026 & 2016 (sowie swissALTI3D)




## Inhalt

- [Auf einen Blick](#auf-einen-blick)
- [Daten: Spezialbefliegungen (STAC)](#daten-spezialbefliegungen-stac)
- [Werkzeuge](#werkzeuge)
- [Bezugssysteme und Methoden](#bezugssysteme-und-methoden)
- [Installation und Start](#installation-und-start)
- [Erste Schritte](#erste-schritte)
- [Optionen des Launchers](#optionen-des-launchers)
- [Projektaufbau](#projektaufbau)
- [Original-Funktionen von God's Eye View](#original-funktionen-von-gods-eye-view)
- [Updates](#updates)
- [Fehlerbehebung](#fehlerbehebung)
- [Sicherheit, Lizenz und Quellen](#sicherheit-lizenz-und-quellen)

---

## Auf einen Blick

- **Alle Spezialbefliegungen seit 2009** (GLAMOS und Rapid Mapping) auf einem 3D-Globus oder
  einer 2D-Karte in LV95: Orthofotos, Oberflächenmodelle, Reliefschattierungen und
  Punktwolken.
- **Zeitachse mit Assets:** Gelbe Markierungen zeigen, wann der Kartenausschnitt beflogen
  wurde. Ein Klick wechselt auf dieses Datum.
- **STAC-Suche über mehrere Kataloge** (swisstopo, Planetary Computer, Earth Search …), nach
  Ausschnitt und Zeitraum; COG und COPC werden direkt als Layer geladen.
- **Geoprocessing im Browser:** DSM-Differenz, Höhenprofil, Hillshade, Neigung und Exposition,
  Höhenlinien, Zonenstatistik, Zeitreihen und Punktwolken-Auswertung.
- **Export mit Metadaten:** Ausdehnung, Bezugssystem, Zeitstand, Herkunft und Lizenz gehen
  mit, soweit sie bekannt sind.
- **Schweizer Bezugssysteme:** Lage in LV95 (EPSG:2056), Höhen in LN02 (EPSG:5728).
- **Ohne Login, API-Key oder GDAL/QGIS-Installation.** Start per Doppelklick; Node.js bringt
  der Launcher selbst mit.

---

## Daten: Spezialbefliegungen (STAC)

Quelle ist die öffentliche STAC-API von swisstopo
(`https://data.geo.admin.ch/api/stac/v1`, STAC 1.0.0), Collection
**`ch.swisstopo.spezialbefliegungen`**. Lesen ist öffentlich, es braucht keine Zugangsdaten.
Die Collection enthält zwei Aufträge, erkennbar am Präfix der Item-ID:

| Auftrag | Item-ID | Inhalt |
|---|---|---|
| **GLAMOS** | `kry-…` | Gletscherbefliegungen (Glacier Monitoring Switzerland) |
| **Rapid Mapping** | `ram-…` | Ereignisdokumentation (z. B. Murgänge, Bergstürze); meist Einzelfotos, einige mit Mosaik, Oberflächenmodell und Punktwolke |

Im Contents Pane unter **Schweiz › swisstopo** hat jeder Auftrag eine eigene Gruppe mit diesen
Layern:

| Layer | Asset | Inhalt |
|---|---|---|
| **DOP** | `…-rgb-mosaic.tif`, ab 2026 `…-rgbn-mosaic.tif` | Orthofoto-Mosaik (COG, 8 Bit). Umschalter **Anzeige: RGB \| NRG**: NRG zeigt 4-Band-Mosaike als Falschfarben-Infrarot |
| **Quick-DOP** (nur Rapid Mapping) | `…-qdop-rgb-mosaic.tif` | Schnell gerechnetes Orthofoto direkt nach dem Ereignis |
| **DSM-Hillshade** | `…-dsm-hillshade.tif` | Reliefschattierung des Oberflächenmodells |
| **DSM-Raster** | `…-dsm-raster.tif` | Höhenwerte (Float32, LN02), farbig je Befliegung von 2 % bis 98 % ihrer Höhen gestreckt; **Data-Info** zeigt die Höhe an einem Punkt |
| **DSM-PointCloud** | `…-pointcloud.copc.laz` | Punktwolke (COPC). Geladen werden nur die Oktree-Knoten im Blickfeld, höchstens 2 Mio. Punkte |

**Zeit:** Jeder Layer zeigt alle Befliegungen *eines* Jahres zusammen. Das Jahr folgt der
Zeitachse am unteren Rand (die zeitlich nächste Befliegung; im Live-Modus die jüngste). Die
Achse erscheint, sobald ein Layer mit Zeitstand eingeschaltet ist:

- **Gelbe Markierungen** sind die Assets der *eingeschalteten* Layer im Kartenausschnitt. Sie
  passen sich an, wenn sich der Ausschnitt oder die Layer-Auswahl ändert.
- **Klick auf eine Markierung** stellt die Zeit auf dieses Datum und holt die Befliegung nach
  vorne. Eine Zahl steht für mehrere nahe Assets; jeder Klick geht zum nächsten.
- **Mausrad** zoomt die Achse, **Doppelklick** zeigt sie wieder ganz.

**Weitere Schweizer Layer:** SWISSIMAGE 10 cm, Landeskarte farbig, swissALTI3D-Relief
(DTM-Hillshade), swissSURFACE3D-Relief (DSM-Hillshade) und das Niederschlagsradar von
MeteoSchweiz.

**Landeskarte als Hintergrund:** Die farbige Landeskarte steht auch unter *Hintergrund Modelle*.
Sie gilt nur für die Schweiz: Ausserhalb zeigt die App Google 3D und kehrt über der Schweiz
zur Landeskarte zurück.

**Basemap-Automatik:** Sobald ein Teil der Alpen im Bild ist (Alpennordrand ab Voralpen),
wechselt die Basemap auf **swisstopo 3D**; ohne Alpen geht es zurück auf Google 3D. Das
Einschalten eines Layers der Gruppe *Schweiz › swisstopo* schaltet die Basemap nicht um: In
Bern bleibt so das Google-3D-Modell (z. B. das Bundeshaus) stehen, die Raster liegen auch
auf Google 3D. Swipe wählt auf dem Globus swisstopo 3D, solange es aktiv ist.
Punktwolken schalten **Dark Canvas** ein: Die gewählte Basemap wird grau und dunkel, auf dem
Globus wie in der 2D-Karte; die Layer behalten ihre Farbe. Eine von Hand gewählte Basemap bleibt: Die
Automatik ersetzt sie nicht mehr, auch nicht nach dem Herauszoomen und zurück in die Schweiz.

---

## Werkzeuge

Die Werkzeuge stehen im Ribbon (Layout ArcGIS Pro) und im Bereich **Werkzeuge**. Ein neues
Werkzeug schliesst das vorherige.

| Ribbon-Gruppe | Werkzeug | Was es macht |
|---|---|---|
| Projekt | **Projekt speichern unter** | Layer, Einstellungen, Kamera, Zeichnungen und temporäre Ergebnisse in eine Datei (`.tellsauge`) speichern, ohne API-Keys |
| | **Projekt öffnen** | Eine solche Datei öffnen und den gespeicherten Stand wieder darstellen |
| | **Link kopieren** | Link auf die aktuelle Ansicht |
| | **Projekt schliessen** | Tell’s Auge beenden; fragt vorher, ob das Projekt gespeichert werden soll |
| Ansicht | **Bookmarks** | Die aktuelle Ansicht als Bookmark speichern, auf eigene Bookmarks zoomen (Dropdown) |
| | **Ort / Koordinaten** | Einen Ort nach Namen suchen, zu vorgegebenen Orten springen (ganze Schweiz, Regionen, Städte, Gletscher) oder Koordinaten in WGS 84, LV95 oder LV03 eingeben und hinfliegen |
| Projektion/Modell, Viewer | | Globus oder 2D-Karte (LV95 und andere), weitere Map-Viewer, Basemap |
| Daten | **Importieren** | Eigene Dateien (GeoJSON, KML, KMZ, GPX, COG, COPC; auch per Drag & Drop) und Online-Daten laden |
| | **Exportieren** | Die Layer des Contents Pane exportieren: Koordinatensystem, Höhensystem (LN02, ellipsoidisch), Ausdehnung, Format, nur selektierte Features; STAC-Dateien auch unverändert oder als GDAL/PDAL-Skript für den Ausschnitt |
| | **STAC-GLAMOS/RM** | Register «STAC - Item/Asset»: die Collection der Spezialbefliegungen kontrollieren: filtern, prüfen, herunterladen, hinzoomen |
| | **STAC-Suche** | STAC-Kataloge weltweit durchsuchen: im Ausschnitt oder in einem gezeichneten Perimeter, nach Thema und Datenformat (COG, COPC …). Die Collections stehen nach Thema, die nächsten zuerst; mit der Maus darüber erscheinen GSD, Zeitraum, Format und Lizenz. Gelistet ist nur, was sich als Layer zeigen lässt. Assets lassen sich als Layer laden, auch in anderen EPSG, mit Rückfrage zum Projektionswechsel. Fehlt der EPSG-Code in der Datei, wird er erkannt oder erfragt |
| Analyse | **Data-Info** | Einen Datensatz anklicken: Quelle, Stand, Befliegung, Links zum STAC-Item |
| | **Info-XYZ** | Einen Punkt anklicken: Koordinaten (LV95, WGS 84) und Höhe (LN02) |
| | **Messen** | Strecke oder Fläche, jeder Wert mit seinem Bezugssystem (siehe [Methoden](#bezugssysteme-und-methoden)) |
| | **Swipe** | Links und rechts einer verschiebbaren Linie vergleichen, auf dem Globus und in 2D: je Seite alle eingeschalteten Layer frei kombinierbar, dazu eine einzelne Aufnahme |
| Selection, Create/Edit Features | | Features auswählen, eigene Layer anlegen, zeichnen und bearbeiten |
| Attributtabelle | | Attribute ansehen, Felder bearbeiten und berechnen, Statistik als Grafik |
| DSM/DTM-Raster Tools | **Hillshade** | Reliefschattierung mit wählbarem Sonnenstand, auch multidirektional |
| | **Neigung & Exposition** | Neigung in Grad oder Prozent, Exposition in Grad |
| | **DSM-Differenz** | DSM-1 minus DSM-2 zweier Befliegungen (DoD) als temporärer Layer |
| | **Höhenprofil** | Gelände und die DSM aller Jahre entlang einer Linie, mit Kennzahlen, PDF und CSV |
| | **Höhenlinien** | Aus einem Höhenraster im Ausschnitt oder in einem Polygon |
| | **Punkt-Höhen-Zeitreihe** | Höhe eines Punkts in allen Befliegungen, mit Trend (Sen) und Signifikanz |
| | **Zonenstatistik** | Höhen, Fläche und Volumen in einem Polygon, auch gegen ein Referenz-DSM; Bericht als Pop-up und PDF mit Kennzahlen (NMAD, Perzentile), Histogramm, Anteilen je Höhenklasse, Karte und Methode |
| DSM/DTM-PointCloud Tools | **Punktwolke rastern** | DSM, tiefster oder mittlerer Punkt oder Punktdichte je Zelle |
| | **Statistik, Querprofil** | Dichte, Höhen und Klassen in einem Polygon; Schnitt entlang einer Linie |
| | **Virtuelle Punktwolke** | Alle Punktwolken im Ausschnitt als VPC für QGIS und PDAL |
| Karte generieren | **Karte erstellen** | Druckbare Karte (A4/A3) mit LV95-Koordinatennetz, als PDF |

Im Pane «Werkzeuge» stehen je Werkzeug die häufigsten Einstellungen. Das Symbol links neben
dem Namen öffnet das Werkzeug als Fenster mit **allen** Einstellungen: Register «Parameter» und,
bei den Rasterwerkzeugen, «Umgebungen» (Ausdehnung, Zellgrösse, Fangraster, Maske,
Rechensystem u. a., je nach Werkzeug). Auswahllisten führen nur, was im Kartenfenster liegt:
das Gebiet in der Bildmitte zuerst, darin das Neuste. Ein Doppelklick auf ein Werkzeug im Ribbon
öffnet das Fenster direkt.

**Contents Pane.** Aufgebaut wie in ArcGIS Pro: oben die Layer-Suche, darunter die Register
Darstellungsreihenfolge, Datenquelle, Auswahl, Editieren, Fangen und Beschriften. Ein
Rechtsklick auf einen Layer öffnet sein Menü: kopieren, entfernen, umbenennen,
Attributtabelle, Diagramm, auf Layer zoomen, Selection, Editing, Beschriftung,
Definitionsabfrage, Symbolisierung, «Export Data» (öffnet *Daten › Exportieren* mit diesem Layer, bei einer Selektion nur die selektierten Features) und Layer-Eigenschaften. Fest eingebaute Layer lassen
sich nur ausschalten, nicht entfernen. Die **Layer-Eigenschaften** sind in Register geordnet:
Allgemein, Quelle, Ausdehnung (WGS 84 und LV95), Koordinatensystem (Lage und Höhe mit EPSG) und
je nach Layer weitere wie Felder und Metadaten.

**Panes.** Die Breite lässt sich am Rand ziehen; geschlossene Register am rechten Rand lassen
sich verschieben.

Die Farbstufen eines DSM-DIFF (Anzahl, Grenzen, Farben) lassen sich im Pane «Symbology»
einstellen. Der Bericht der Zonenstatistik wählt seine Stufen selbst nach der Verteilung der Werte; Karte,
Histogramm und Tabelle tragen dieselben Farben.

**Zuschneiden (Clipping):** Jedes Werkzeug, das Raster oder Punktwolken flächig auswertet,
bietet im Dropdown die Polygone aus dem Contents Pane und **Clip-Perimeter zeichnen …** an.
Gerechnet und ausgegeben werden nur Daten innerhalb des Polygons. Gezeichnete Clip-Perimeter
gelten für die laufende Sitzung und in allen Werkzeugen.

Die Statusleiste zeigt die Koordinaten des Mauszeigers: mit der Basemap swisstopo 3D über
der Schweiz in LV95 mit LN02-Höhe, sonst in WGS 84.

### Höhenprofil

Linie in der Karte zeichnen, Quellen wählen, **Profil erstellen**. Das Ergebnis öffnet ein
eigenes Register «Höhenprofil – NAME».

- **Quellen:** Gelände swissALTI3D (Profildienst von swisstopo, mit dem Stand der Kacheln
  entlang der Linie) und bis zu 12 DSM-Raster aller Jahre und beider Aufträge. Auch DSM, die
  die Linie nur teilweise abdecken: ihre Kurve beginnt und endet dort, wo sie Daten haben.
- **Abtastung:** alle 0.5 m, mindestens 50 und höchstens 2000 Stützstellen.
- **Kennzahlen je Quelle:** Höhe bei A und B, Min/Max, Auf- und Abstieg, Länge entlang der
  Oberfläche, Abdeckung sowie die Differenz zum jüngsten DSM (Mittel, Min/Max; positiv =
  die Quelle liegt höher).
- **Übersichtskarte** mit der Profillinie links neben der Tabelle: Landeskarte 1:25 000;
  bei langen Linien (über 5 m pro Bildpixel, etwa ab 2 km) die Landeskarte in dem Massstab,
  den swisstopo für den Ausschnitt wählt.
- **Export:** PDF (A4 quer, direkt erzeugt, ohne Druckdialog) und CSV (Semikolon, UTF-8).

### DSM-Differenz

DSM-1 minus DSM-2 auf einem gemeinsamen Raster in LV95 («DEM of Difference»).

- **Raster:** Zellgrösse 0.5 bis 20 m (Vorgabe: die feinste mit höchstens 16 Mio. Zellen),
  Ursprung auf Vielfache der Zellgrösse ausgerichtet; Ergebnisse verschiedener Läufe sind
  also deckungsgleich.
- **Abtastung:** je COG die Übersichtsstufe passend zur Zellgrösse, bilinear in der
  Zellmitte.
- **Darstellung:** feste Klassen 1, 2, 3, 5, 7, 10, 20 und 50 m; |Δh| < 1 m bleibt
  durchsichtig. Rot = DSM-1 tiefer (z. B. Gletscherschwund), Grün = höher (ColorBrewer
  «Reds»/«Greens»).
- **Export:** COG oder TIFF mit World-File (`.tfw`), beide in LV95.
- Eine Nachweisgrenze (Level of Detection) ist nicht abgezogen; siehe Wheaton et al. (2010).

### STAC - Item/Asset

Das eigene Monitoring-Tool STAC-Monitor ([`stac-monitor/`](stac-monitor/README.md)) als
Register im Browser, mit der Überschrift *STAC-Collection: ch.swisstopo.spezialbefliegungen*.
Die ITEM-Liste lädt die Brücke schon beim Start von Tell’s Auge, parallel zum Aufbau der
3D-Ansicht; beim Öffnen ist sie meist schon da, sonst zeigt das Register den Ladefortschritt.
**Neu laden** holt den neusten Stand (z. B. nach einem Upload). Filter nach Auftrag (Vorgabe:
Alle), Jahr, Gebiet, Asset-Key oder Dateiendung (Vorgabe: tif/tiff und copc.laz/laz),
Assets prüfen (HEAD: Status, Grösse, Datum), Links exportieren (STAC-Browser, STAC-JSON,
Download-Links) und herunterladen. **Zoom to Asset** schaltet den passenden Layer ein, setzt
die Zeitachse auf die Befliegung und zoomt hin. Einzelfotos (JPG) öffnen sich in einem
eigenen Register. Die Arbeit macht eine lokale Python-Brücke (`stac/stac_bridge.py`), die
der Launcher mitstartet.

### Karte erstellen

Die Kamera schaut für die Aufnahme senkrecht und orthografisch auf den Ausschnitt, in der
Schweiz nach LV95-Gitternord gedreht. Das Koordinatennetz wird nicht geschätzt: jede
Gitterlinie wird exakt in das Bild projiziert. Wählbar sind Titel, A4/A3, hoch/quer und
Massstab (1:1000 bis 1:50 Mio.). Die Karte öffnet sich als Register; «Drucken → Als PDF
speichern» erzeugt das PDF.

### Exportieren

- **Herunterladen:** die ganzen Dateien vom STAC-Server direkt in einen gewählten Ordner
  (Streaming, auch mehrere GB). Temporäre Ergebnisse wie DSM-DIFF stehen zuoberst.
- **Nur den Ausschnitt:** ein Windows-Skript (`.bat`) mit `gdal_translate -projwin …
  /vsicurl/…` und `pdal translate --readers.copc.bounds`, auszuführen in der OSGeo4W-Shell
  (z. B. nach `call "<QGIS>\bin\o4w_env.bat"`). Nur hierfür braucht es GDAL/PDAL.

- **Berechnete und importierte Layer** (Export-Symbol im Contents Pane): Raster als COG,
  GeoTIFF, ASCII Grid, XYZ oder PNG, Vektoren als GeoJSON, Shapefile, KML, GPX, DXF oder CSV,
  Punktwolken als LAS oder XYZ, mit wählbarem Bezugssystem.

**Metadaten:** Neben jeder Layer-Datei liegt eine gleichnamige `.qmd`-Datei (beim Shapefile im
ZIP). QGIS liest sie beim Laden automatisch und zeigt unter *Layer Properties › Information*
Titel, Beschreibung, räumliche und zeitliche Ausdehnung, Lizenz, Anbieter, Links und
Verarbeitungsschritte. Beide Dateien müssen im gleichen Ordner bleiben. GeoTIFF tragen die
Angaben zusätzlich in sich (`gdalinfo`). Unbekannte Angaben bleiben leer.

---

## Bezugssysteme und Methoden

| Grösse | System | Hinweis |
|---|---|---|
| Lage | CH1903+ / LV95 (EPSG:2056) | Alle Rasterdaten, Profile, Exporte; Messen «eben» wie in der amtlichen Vermessung |
| Höhe | LN02 (EPSG:5728) | Gebrauchshöhen der Befliegungen und von swissALTI3D |
| Globus | WGS 84 (EPSG:4326 / ECEF EPSG:4978) | Cesium rechnet erdfest auf dem WGS84-Ellipsoid |
| Eingabe | zusätzlich LV03 (EPSG:21781) | nur im Werkzeug Koordinaten |

- **LV95 ↔ WGS 84:** strenge Formeln der schiefachsigen Zylinderprojektion nach swisstopo
  (2016) mit 3-Parameter-Datumsübergang; gegen REFRAME auf rund 1 cm geprüft.
- **LN02 ↔ ellipsoidische Höhe:** über ein Raster aus dem swisstopo-Dienst REFRAME (HTRANS
  und Geoid CHGeo2004). Die verbreitete Näherungsformel lässt das Geoid weg (in den Alpen bis
  3 m Fehler).
- **Messen:** Länge, Fläche, Umfang und Azimut eben in LV95; zusätzlich die geodätische
  Länge auf dem WGS84-Ellipsoid (Vincenty); Höhen in LN02 aus der angeklickten Oberfläche.

### Warum kein GDAL/OSGeo4W nötig ist

Die App läuft ganz im Browser (JavaScript). GDAL und PDAL werden weder mitgeliefert noch
online aufgerufen. Stattdessen:

- **COG:** ein eigener, schlanker Leser (`tells-eye-view/src/data/cogReader.js`) für das
  Profil, das swisstopo ausliefert: gekachelt, LZW/Deflate/JPEG, Übersichtsstufen,
  Georeferenz. Alles andere lehnt er mit klarer Meldung ab.
- **COPC/LAZ:** die Bibliotheken [`copc`](https://github.com/connormanning/copc.js) (MIT) und
  [`laz-perf`](https://github.com/hobuinc/laz-perf) (Apache 2.0, als WebAssembly).
- **Transformationen:** eigene Umsetzung der swisstopo-Formeln (siehe oben) statt PROJ.
- **Gelände entlang einer Linie:** Profildienst `api3.geo.admin.ch`.

Der Preis: Die eigenen Leser können weniger als GDAL (z. B. keine Streifen-TIFFs). Für die
Produkte von swisstopo reicht es; für allgemeine Daten bleibt GDAL/PDAL das Werkzeug, darum
der Skript-Export.

**Normen und Formate:** STAC 1.0.0, OGC WMS 1.3.0 / WMTS, OGC Cloud Optimized GeoTIFF,
COPC 1.0 (LAS 1.4), OGC 3D Tiles.

---

## Installation und Start

### Voraussetzungen

| Was | Wozu |
|---|---|
| Windows 10/11, x64 oder ARM64 | Der Launcher ist nur für Windows gebaut |
| Python ≥ 3.10 | Führt `main/main.py` aus. Nur die Standardbibliothek; das System-Python genügt |
| Python-Paket `requests` | Für den STAC-Monitor: `py -3 -m pip install requests` |
| Git | Zum Klonen und für `--update` |
| Internet | Beim ersten Start und für die Daten |
| Browser mit WebGL 2 und Hardwarebeschleunigung | Chrome, Edge oder Firefox |

Node.js muss **nicht** installiert sein; der Launcher bringt es selbst mit.

### Installation

```bat
git clone https://github.com/LukasUrwyler-swisstopo/TellsAuge-gods-eye-view.git TellsAuge
```

Danach einmal **`bat\Verknuepfung-erneuern.bat`** doppelklicken: Das legt im Projektordner die
Verknüpfung **`Tell's Auge`** mit dem App-Icon an. (Sie speichert absolute Pfade und ist
darum nicht im Repo. Nach dem Umbenennen oder Verschieben des Ordners nochmals ausführen.)

### Starten und beenden

1. Doppelklick auf **`Tell's Auge`** (oder auf `bat\TellsAuge.bat`).
2. Ein neues Browserfenster öffnet sich auf **http://127.0.0.1:4173**, im Vollbild (F11; ohne: `python main/main.py --window`).
3. Beenden: im Ribbon **Projekt › Projekt schliessen**, oder **Ctrl+C** im Konsolenfenster (die Rückfrage «Batchvorgang abbrechen (J/N)?» mit
   **J** beantworten) oder das Fenster schliessen.

Der erste Start dauert 1–2 Minuten (Download von Node.js und den Paketen), danach startet die
App in wenigen Sekunden.

---

## Erste Schritte

Die App startet einmal je Browser-Sitzung in der Ansicht **Tell’s Auge**: Layout ArcGIS Pro,
links das Contents Pane mit zugeklappten Gruppen, alle Layer aus, Blick schräg auf den
Aletschgletscher. Danach kreist die Kamera um den Gletscher und geht dabei in die 2D-Karte über
(LV95, SWISSIMAGE, Gitternord oben);
wer vorher klickt oder scrollt, bleibt auf dem Globus. Das Intro lässt sich unter
*Einstellungen › Allgemein* abschalten; dort lässt sich auch die Oberfläche von dunkel auf hell
umstellen. Ein Neuladen behält die eigene Layer-Wahl, ein geteilter Link seinen
Zustand (`?welcome=0` startet ohne, `?welcome=1` wendet die Ansicht erneut an).

1. **Daten zeigen:** Im Contents Pane *Schweiz › swisstopo › Spezialbefliegungen - GLAMOS*
   aufklappen und **DOP** einschalten. Über den Alpen wechselt die Basemap von selbst auf
   swisstopo 3D.
2. **Jahr wählen:** Auf der Zeitachse unten eine gelbe Markierung anklicken; der Layer zeigt jeweils
   alle Befliegungen des Jahres.
3. **Hinfliegen:** Mit **Ort / Koordinaten** eine LV95-Koordinate eingeben, z. B. einen Gletscher,
   oder über **STAC - Item/Asset › Zoom to Asset**.
4. **Analysieren:** **Höhenprofil** über die Gletscherzunge ziehen und die DSM mehrerer Jahre
   vergleichen, oder mit **DSM-Differenz** den Höhenverlust flächig rechnen.
5. **Weitergeben:** Profil als PDF, Differenz als COG, Karte über **Karte erstellen**,
   Ansicht über **Link kopieren**.

---

## Optionen des Launchers

Die Optionen lassen sich an die Batch-Datei oder direkt an `main/main.py` anhängen und
kombinieren, z. B. `bat\TellsAuge.bat --update --fresh`.

| Option | Wirkung | Wann verwenden |
|---|---|---|
| *(keine)* | Normaler Start | Im Alltag |
| `--update` | Holt den neusten Stand des Projekts (`git pull --ff-only` im Projektordner); neue Pakete werden danach automatisch installiert | Wenn es eine neue Version gibt |
| `--fresh` | Löscht den Vite-Cache (`node_modules/.vite`) vor dem Start | Wenn die Seite nach einem Update weiss bleibt oder Fehler zeigt |
| `--reinstall` | Installiert alle Pakete neu (`npm ci`) | Wenn eine Installation abgebrochen wurde |
| `--port N` | Sucht ab Port `N` statt ab 4173 einen freien Port | Wenn 4173 dauerhaft belegt ist |
| `--no-browser` | Öffnet den Browser nicht automatisch | Wenn der Tab schon offen ist |
| `--doctor` | Setup-Diagnose (Node/npm, Pakete, erkannte API-Keys) und beenden | Zur Kontrolle der Einrichtung |
| `-h`, `--help` | Hilfe anzeigen | |

### Was beim Start passiert

1. **App prüfen:** Fehlt `tells-eye-view/`, bricht der Launcher mit dem Hinweis zum Klonen ab.
   Mit `--update` holt er vorher den neusten Stand.
2. **Node.js prüfen:** Fehlt das portable Node.js 24 LTS in `runtime/`, wird es von
   [nodejs.org](https://nodejs.org/dist/) geladen und vor dem Entpacken anhand von
   `SHASUMS256.txt` geprüft (SHA-256).
3. **Pakete prüfen:** `npm ci` läuft nur, wenn `node_modules` fehlt oder sich
   `package-lock.json` bzw. die Node-Version geändert hat (Merker: `runtime/install.stamp`).
4. **Port suchen:** ab 4173 der erste freie.
5. **STAC-Brücke starten:** `stac/stac_bridge.py` läuft mit demselben Python auf
   `127.0.0.1` ab Port 4290 und nutzt `stac-monitor/api/stac_api.py`. Der Vite-Server leitet
   `/stac-bridge` mit einem zufälligen Token dorthin weiter. Die Brücke lädt sofort die
   ITEM-Liste der Collection (`--no-preload` an `stac_bridge.py` schaltet das ab). Ohne Brücke
   läuft die App normal, nur das Register STAC - Item/Asset meldet, dass sie fehlt.
6. **Server starten:** Der Vite-Server bindet nur an `127.0.0.1`; sobald er antwortet, öffnet
   sich der Browser.

### Keine Konflikte mit anderer Software

- **Node.js** liegt portabel in `runtime/`. Es wird nichts installiert und kein PATH verändert.
- **Systemvariablen** `NODE_OPTIONS`, `NODE_PATH` und ein globales `npm_config_prefix` werden
  für den Server ausgeblendet; npm nutzt einen eigenen Cache in `runtime/npm-cache`.
- **Puppeteer** lädt keinen eigenen Chrome (`PUPPETEER_SKIP_DOWNLOAD=1`); er wird nur für die
  QA-Tests gebraucht.
- **Beenden** beendet den ganzen Prozessbaum (Node, esbuild, STAC-Brücke).

---

## Projektaufbau

```
TellsAuge/
├─ Tell's Auge               Verknüpfung (legt bat/Verknuepfung-erneuern.bat an)
├─ README.md                 diese Datei
├─ bat/
│  ├─ TellsAuge.bat          Startskript (ruft main/main.py)
│  └─ Verknuepfung-erneuern.bat
├─ ico/TellsAuge.ico         Icon der Verknüpfung
├─ main/main.py              Launcher (Konfiguration oben in der Datei)
├─ stac/stac_bridge.py       lokale Brücke zum STAC-Monitor
├─ stac-monitor/             STAC-Monitor (eigenes Tool, auch als Tkinter-GUI nutzbar)
├─ tells-eye-view/           die App: Mod von God's Eye View (Vue 3, CesiumJS, Vite)
│  ├─ src/geoprocessing/     Höhenprofil, DSM-Differenz, Swipe, Messen, Export
│  ├─ src/layers/swissSpecialFlights/   Layer der Spezialbefliegungen (STAC, COG, COPC)
│  ├─ src/data/              COG-Leser, LV95/LN02-Transformationen
│  ├─ node_modules/          installierte Pakete (nicht im Repo)
│  └─ .env                   deine API-Keys (optional, nicht im Repo)
├─ gods-eye-view-upstream.git/   Git-Historie des Originals (nur lokal, optional)
├─ runtime/                  portables Node.js und npm-Cache (nicht im Repo)
└─ logs/launcher.log         Meldungen des Launchers (nicht im Repo)
```

**Speicherbedarf:** rund 1.1 GB (Git-Historie ≈ 235 MB, App ≈ 175 MB, `node_modules`
≈ 460 MB, `runtime` ≈ 210 MB) plus ≈ 285 MB für die optionale Upstream-Historie.
`runtime/npm-cache` darf gelöscht werden.

### Upstream-Änderungen übernehmen

`tells-eye-view/` ist ein normaler Ordner im Repo, kein eigenes Git-Repo. Die Historie des
Originals liegt nur lokal in `gods-eye-view-upstream.git/` (von Git ignoriert). Sie enthält
keine eigene Arbeit und lässt sich jederzeit neu holen:

```bat
git clone --bare https://github.com/bilawalsidhu/gods-eye-view.git gods-eye-view-upstream.git
```

Neuerungen des Originals seit dem Basis-Stand `c733e4d2a` ansehen:

```bat
git --git-dir=gods-eye-view-upstream.git fetch origin
git --git-dir=gods-eye-view-upstream.git log --oneline c733e4d2a..origin/main
git --git-dir=gods-eye-view-upstream.git diff c733e4d2a origin/main -- <pfad>
```

Übernommen wird von Hand, Datei für Datei: Der Mod greift tief in die Oberfläche ein, ein
automatisches Zusammenführen würde ihn überschreiben.

---

## Original-Funktionen von God's Eye View

Aus dem Original sind die Datenebenen unter *World* weiterhin verfügbar, u. a. Live-Flüge
(OpenSky), Schiffe (AIS), Satelliten, Erdbeben, Wetter, öffentliche Kameras und
Raketenstarts. Die anderen Ansichten und Darstellungsstile des Originals (CRT, NVG, FLIR,
Anime, Noir) sind entfernt; der Globus zeigt immer den Stil «Normal».

- **Flights** einschalten und ein Flugzeug anklicken: Die Kamera folgt ihm; mit **COCKPIT**
  fliegst du mit.
- **Satellites** einschalten und die ISS anklicken.
- **Cameras** einschalten: Die öffentlichen Kamerabilder werden in die 3D-Szene projiziert.

| Taste | Funktion |
|---|---|
| `H` | HUD ein/aus |
| `D` | Objekterkennung ein/aus |
| `C` | CCTV-Kameras |
| `` ` `` | Bildrate anzeigen |
| `Esc` | Verlassen / zurück |

### API-Keys (optional)

Für die Schweizer Daten und Werkzeuge braucht es **keine** Keys. Einige Funktionen des
Originals werden mit Keys freigeschaltet:

| Key | Schaltet frei | Kosten | Bezug |
|---|---|---|---|
| **Cesium ion** | Google Photorealistic 3D, Welt-Terrain | gratis (Community-Plan, nur privat/nicht-kommerziell) | [cesium.com/ion](https://cesium.com/ion) |
| **Google Maps** | Photorealistic 3D direkt, Ortssuche, Street View | nutzungsabhängig | [Google Cloud Console](https://console.cloud.google.com/) |
| **OpenAI** / Gemini | Sprachsteuerung, KI-Zusammenfassung | nutzungsabhängig (Sperre bei $5) | [platform.openai.com](https://platform.openai.com) |
| **AISStream** | Live-Schiffe | gratis | [aisstream.io](https://aisstream.io) |
| **NASA FIRMS** | Aktive Brände | gratis | [firms.modaps.eosdis.nasa.gov](https://firms.modaps.eosdis.nasa.gov/api/map_key/) |
| **TomTom** | Live-Verkehrsfluss | gratis (Kontingent) | [my.tomtom.com](https://my.tomtom.com/keys) |
| **Mapillary** | Street-Level-Fotos | gratis | [mapillary.com](https://www.mapillary.com/dashboard/developers) |
| **OpenSky** | Mehr Flug-Abfragen | gratis | [opensky-network.org](https://opensky-network.org) |

**Eintragen:** unten rechts **POWER UP** → Key einfügen → **SAVE KEYS** (oder
`http://127.0.0.1:4173/?setup=1`). Die Keys landen im Klartext in `tells-eye-view/.env`, die
Git ignoriert. Die Keys für Google Maps und Cesium ion sieht der Browser: beim Anbieter auf
`http://127.0.0.1:4173` einschränken und für Google ein Budget-Limit setzen
([`SECURITY.md`](tells-eye-view/SECURITY.md)). `--doctor` zeigt, welche Keys erkannt werden.

---

## Updates

**Tell’s Auge aktualisieren:** `bat\TellsAuge.bat --update`, bei Problemen danach
zusätzlich `--fresh`.

**Node.js aktualisieren:**
1. Die neuste 24er-Version auf [nodejs.org/dist](https://nodejs.org/dist/) nachschlagen.
2. In `main/main.py` die Konstante `NODE_VERSION` anpassen.
3. Neu starten: Der Launcher lädt die neue Version und installiert die Pakete neu.
4. Den alten Ordner `runtime/node-v<alt>-win-x64` von Hand löschen.

Die App verlangt Node **24.x (≥ 24.14) oder 26.x** (`engines` in
`tells-eye-view/package.json`). Ab 24.22.1 sind die Sicherheitsfixes vom 21.10.2026 enthalten.

---

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| Fenster schliesst sofort / «Python nicht gefunden» | Python ≥ 3.10 installieren. Die Batch-Datei versucht zuerst `py -3`, dann `python` |
| «Die App fehlt in …\tells-eye-view» | Das Projekt ist unvollständig: neu klonen (siehe [Installation](#installation)) |
| Register STAC - Item/Asset: «Die STAC-Brücke läuft nicht» | Über `Tell's Auge` bzw. `bat\TellsAuge.bat` starten (nicht `npm run dev`). Fehlt `requests`, zeigt das Register den Installationsbefehl |
| Layer der Spezialbefliegungen bleiben leer | Zeitachse prüfen: nicht jedes Gebiet wird jedes Jahr beflogen. **Data-Info** zeigt, welche Befliegung an einem Punkt liegt |
| «Port 4173 belegt – versuche nächsten» | Kein Fehler; der Launcher nimmt 4174 usw. Einstellungen im Browser gelten pro Port |
| Seite bleibt weiss / Fehler nach Update | `--fresh`, im Browser **Ctrl+F5** |
| Globus ruckelt stark | Hardwarebeschleunigung im Browser aktivieren (`chrome://gpu` bzw. `edge://gpu`) |
| «Zugriff verweigert» beim ersten Start | Der Virenscanner sperrt die frisch entpackte `node.exe` kurz; der Launcher versucht es erneut, sonst nochmals starten |
| `npm ci` schlägt fehl | Internetverbindung prüfen, dann `--reinstall`. Hinter einem Firmen-Proxy vorher `HTTPS_PROXY` setzen |
| «Server antwortet nach 180 s noch nicht» | Ausgabe im Konsolenfenster prüfen; Meldungen stehen in `logs/launcher.log` |
| Alles zurücksetzen | `runtime/` und `tells-eye-view/node_modules/` löschen; der nächste Start installiert alles neu (die Keys in `.env` bleiben) |

---

## Sicherheit, Lizenz und Quellen

- **Netzwerk:** Der Server ist nur auf diesem Rechner erreichbar (`127.0.0.1`). Das ist
  gewollt, denn er leitet Anfragen mit deinen API-Keys an die Anbieter weiter. Vor einer
  Freigabe im LAN unbedingt [`SECURITY.md`](tells-eye-view/SECURITY.md) lesen.
- **Datenqualität:** Die App zeigt öffentliche Daten und Daten von Drittanbietern; sie können
  verzögert, unvollständig oder falsch sein. Nicht für Navigation, Notfälle oder andere
  sicherheitskritische Zwecke.
- **Lizenz:** Der Code steht wie das Original unter der MIT-Lizenz
  ([`LICENSE`](tells-eye-view/LICENSE)). Für die Daten gelten die Bedingungen der Anbieter
  ([`DATA_SOURCES.md`](tells-eye-view/DATA_SOURCES.md)); die Geodaten von swisstopo sind frei
  nutzbar mit Quellenangabe «© swisstopo».
- **Deinstallation:** den Ordner `TellsAuge/` löschen. Ausserhalb wird nichts installiert
  und nichts in der Registry verändert; im Browser bleiben höchstens Website-Daten für
  `127.0.0.1:4173`.

### Quellen

- swisstopo (2016): *Formeln und Konstanten für die Berechnung der Schweizerischen
  schiefachsigen Zylinderprojektion und der Transformation zwischen Koordinatensystemen.*
  Bundesamt für Landestopografie, Wabern.
- Wheaton, J. M., Brasington, J., Darby, S. E. & Sear, D. A. (2010): Accounting for
  uncertainty in DEMs from repeat topographic surveys. *Earth Surface Processes and
  Landforms* 35, 136–156.
- Brewer, C. A. (2003): ColorBrewer, [colorbrewer2.org](https://colorbrewer2.org).
- STAC Specification 1.0.0, [stacspec.org](https://stacspec.org); COPC 1.0,
  [copc.io](https://copc.io); OGC Cloud Optimized GeoTIFF Standard (2023).

### Weiterführend

- STAC-Monitor: [`stac-monitor/README.md`](stac-monitor/README.md)
- Original-README mit allen Funktionen des Originals: [`tells-eye-view/README.md`](tells-eye-view/README.md)
- Technischer Stand der App: [`tells-eye-view/docs/CURRENT-STATE.md`](tells-eye-view/docs/CURRENT-STATE.md)
- Original-Projekt: <https://github.com/bilawalsidhu/gods-eye-view>
- Daten: [STAC-Browser der Collection](https://data.geo.admin.ch/browser/index.html#/collections/ch.swisstopo.spezialbefliegungen)
