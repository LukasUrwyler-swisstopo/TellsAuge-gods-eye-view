# Tell’s Auge

**Ein GIS im Browser: Geodaten aus STAC-Katalogen weltweit finden, auf dem 3D-Globus oder in
2D-Projektion ansehen, auswerten, simulieren und exportieren. Ohne Download, ohne Login, ohne
GIS-Installation.**

Wie viel Eis hat ein Gletscher seit 2016 verloren? Wo hat ein Murgang Material abgetragen, wo
abgelagert? Wie weit käme ein Bergsturz, und welche Strassen stünden bei einem Hochwasser unter
Wasser? Die Daten dafür sind öffentlich. Tell’s Auge macht sie ohne Umweg nutzbar: Gebiet
wählen, Layer einschalten, durch die Jahre gehen, rechnen, exportieren.

## Was Tell’s Auge kann

| | |
|---|---|
| **Daten finden** | [STAC-Suche](#stac-suche) über 29 ausgewählte Anbieter und die öffentlichen Kataloge des STAC Index, zusammen über 8000 Collections¹. Das Nächste steht zuerst. DEM, DGM, DOM oder Höhenmodell liefern dieselben Treffer, ebenso Orthofoto, DOP oder Luftbild |
| **Höhen der ganzen Schweiz** | swissALTI3D (Gelände) und swissSURFACE3D (Oberfläche) als landesweite Raster mit 0.5 m Auflösung, direkt in allen Raster-Werkzeugen |
| **17 Jahre Spezialbefliegungen** | Gletscher (GLAMOS) und Naturereignisse (Rapid Mapping) seit 2009: Orthofotos, Oberflächenmodelle und Punktwolken auf einer Zeitachse |
| **Veränderung messen** | [Co-Registrierung, Volumen mit ±, Änderungsflächen, M3C2, Massenbilanz](#veränderung-auswerten), DSM-Differenz, Höhenprofil über alle Jahre, Zeitreihe an einem Punkt mit Trend, Zonenstatistik |
| **Abläufe wiederholen** | [Rezept](#rezept-und-neue-befliegungen): Rechenschritte aufnehmen und mit der nächsten Befliegung wiederholen; Hinweis, wenn es im eigenen Gebiet neue Aufnahmen gibt |
| **Naturgefahren simulieren** | [Hochwasser](#hochwasser) mit aktuellen Messwerten von BAFU und MeteoSchweiz; [Bergsturz](#bergsturz) mit 3D-Animation von Sturzmasse, Blöcken und Staub. In der Schweiz und [weltweit](#simulieren-ausserhalb-der-schweiz) |
| **TIN erstellen und bearbeiten** | [TIN](#tin) aus Höhenraster (VIP, Z-Toleranz) oder Punktwolke, Symbology mit Punkten, Höhenlinien, Kanten und Oberfläche, [Edit TIN](#edit-tin) |
| **Punktwolken auswerten** | COPC im Browser: rastern, [TIN](#tin) (Delaunay, Thiessen), Dichte und Klassen, Querprofil, virtuelle Punktwolke. [In 3D zeigen](#punktwolken-in-3d-splatting-kantenmodell-brep) als Splatting, Kantenmodell oder BRep |
| **Arbeiten wie im Desktop-GIS** | Contents Pane, Attributtabelle, Selektion nach Lage und Attribut, Editieren mit Fangen, Symbolisierung, 2D-Karte in LV95 und weiteren Projektionen |
| **Genauigkeit prüfen** | [DSM-Qualität](#dsm-qualität): RMSE, NMAD, 95-%-Wert, Lageversatz und Kontrollpunkte als QC-Bericht |
| **Ergebnisse weitergeben** | [Ereignisdossier](#ereignisdossier) und Berichte als PDF, Karten mit LV95-Netz, Export als COG, GeoTIFF, Shapefile, GeoPackage, GeoJSON, DXF, LAS und weitere, mit Metadaten für QGIS |

<sub>¹ Zählung vom 29.12.2026: 106 von 133 Katalogen antworteten, mit 8236 Collections. Davon sind
616 Höhendaten von 32 Anbietern und 1026 Orthophotos und Luftbilder von 23 Anbietern. Die Kataloge
gehören Dritten; Zahl und Verfügbarkeit ändern sich.</sub>

**Warum das ohne Download geht:** Die App liest aus den Cloud-Formaten COG und COPC nur die Teile,
die sie für Ansicht und Rechnung braucht. Gerechnet wird lokal im Browser, die Simulationen
wenn möglich auf der Grafikkarte.

![Bericht einer Hochwassersimulation](docs/bilder/hochwasser-bericht.jpg)
Abbildung 1: Hochwasser auf swissSURFACE3D, Bericht mit Karte und Methode (Beispiel mit frei
gewähltem Abfluss, keine Gefahrenbeurteilung)

![3D-Animation einer Bergsturzsimulation](docs/bilder/bergsturz-animation.jpg)
Abbildung 2: Bergsturz als 3D-Animation auf swissALTI3D (fiktives Beispiel, keine
Gefahrenbeurteilung)

<img width="2542" height="1267" alt="image" src="https://github.com/user-attachments/assets/606613bc-8043-481f-9dc8-70fde0ecf0a1" />
Abbildung 3: "Silvretta" DOPmosaik RGBN 8BIT, STAC-Asset (COGTIFF)

<img width="2536" height="1264" alt="image" src="https://github.com/user-attachments/assets/7ee09229-636f-45d6-ad83-ffefe1f14b97" />
Abbildung 4: Höhenprofil bei "Silvretta" 2026 & 2016 (sowie swissALTI3D)

**Für wen:** Fachleute aus Geomatik, Fernerkundung, Glaziologie und Naturgefahren sowie alle,
die Befliegungsdaten ansehen und auswerten wollen, ohne zuerst Gigabytes herunterzuladen.

**Besonders abgestimmt** ist die App auf die STAC-Collection
`ch.swisstopo.spezialbefliegungen` mit den Aufträgen **GLAMOS** und **Rapid Mapping**: eigene
Layer je Produkt, eine Zeitachse über alle Befliegungen und LV95 / LN02 als Bezugssysteme.

**Gleich ausprobieren:** [Installation und Start](#installation-und-start), danach die
[ersten Schritte](#erste-schritte).

> **Ein Mod von God's Eye View.** Tell’s Auge baut auf dem Open-Source-Projekt
> [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) von Bilawal Sidhu auf
> (MIT-Lizenz, Basis: Upstream-Stand `c733e4d2a`). Neu sind die STAC-Anbindung, die
> Geoverarbeitung, die Schweizer Bezugssysteme und eine Oberfläche im Stil von ArcGIS Pro.
> Die [Original-Funktionen](#original-funktionen-von-gods-eye-view) (Live-Flüge, Satelliten,
> Kameras …) sind weiterhin da, aber Nebensache.

## Inhalt

- [Was Tell’s Auge kann](#was-tells-auge-kann)
- [Daten: Spezialbefliegungen (STAC)](#daten-spezialbefliegungen-stac)
- [Werkzeuge](#werkzeuge)
  - [STAC-Suche](#stac-suche)
  - [Hochwasser](#hochwasser) und [Bergsturz](#bergsturz), auch [weltweit](#simulieren-ausserhalb-der-schweiz)
  - [DSM-Qualität](#dsm-qualität)
  - [Veränderung auswerten](#veränderung-auswerten), [Ereignisdossier](#ereignisdossier), [Rezept und neue Befliegungen](#rezept-und-neue-befliegungen)
  - [4D Data Cube](#4d-data-cube): Zeitreihen aus DSM-Rastern und Luftbildern
  - [Höhenprofil](#höhenprofil), [DSM-Differenz](#dsm-differenz), [TIN](#tin), [Edit TIN](#edit-tin)
  - [Punktwolken in 3D: Splatting, Kantenmodell, BRep](#punktwolken-in-3d-splatting-kantenmodell-brep)
  - [Aufbau der Werkzeuge](#aufbau-der-werkzeuge), [Perimeter und Ergebnisse](#perimeter-und-ergebnisse)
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

**Höhenmodelle der ganzen Schweiz:** **swissALTI3D DTM-Raster** (Gelände) und **swissSURFACE3D
DSM-Raster** (Oberfläche mit Gebäuden und Wald) liegen im STAC als einzelne 1-km-Kacheln. Die App
setzt sie zu je einem landesweiten Raster zusammen (0.5 m, LV95 / LN02, je Kachel die neuste
Ausgabe). Beide stehen in den Raster-Werkzeugen zuoberst in der Auswahl, auch wenn der Layer
ausgeschaltet ist.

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

| Ribbon-Thema | Werkzeug | Was es macht |
|---|---|---|
| Projekt | **Projekt speichern unter** | Layer, Einstellungen, Kamera, Zeichnungen und temporäre Ergebnisse in eine Datei (`.tellsauge`) speichern, ohne API-Keys |
| | **Projekt öffnen** | Eine solche Datei öffnen und den gespeicherten Stand wieder darstellen |
| | **Link kopieren** | Link auf die aktuelle Ansicht |
| | **Projekt schliessen** | Tell’s Auge beenden; fragt vorher, ob das Projekt gespeichert werden soll |
| Ansicht | **Bookmarks** | Die aktuelle Ansicht als Bookmark speichern, auf eigene Bookmarks zoomen (Dropdown) |
| | **Ort / Koordinaten** | Einen Ort nach Namen suchen, zu vorgegebenen Orten springen (ganze Schweiz, Regionen, Städte, Gletscher) oder Koordinaten in WGS 84, LV95 oder LV03 eingeben und hinfliegen |
| CRS/Modell, Viewer | | Globus oder 2D-Karte (LV95 und andere), weitere Map-Viewer, Basemap |
| Daten | **Importieren** | Eigene Dateien laden, auch per Drag & Drop: GeoTIFF und COG, TIFF mit World-File (`.tfw`, dazu `.prj`), COPC, GeoJSON, GeoPackage, Shapefile (`.zip` oder lose Dateien), KML, KMZ, GPX; dazu Online-Daten |
| | **Exportieren** | Die Layer des Contents Pane exportieren: Koordinatensystem, Höhensystem (LN02, ellipsoidisch), Ausdehnung, Format, nur selektierte Features; STAC-Dateien auch unverändert oder als GDAL/PDAL-Skript für den Ausschnitt |
| | **STAC-GLAMOS/RM** | Register «STAC - Item/Asset»: die Collection der Spezialbefliegungen kontrollieren: filtern, prüfen, herunterladen, hinzoomen |
| | **STAC-Suche** | STAC-Kataloge weltweit durchsuchen und Assets direkt als Layer laden, siehe [STAC-Suche](#stac-suche) |
| Selection | | Features von Hand, **nach Attribut** oder **nach Lage** auswählen (schneiden, berühren, innerhalb, enthalten, Abstand; Begriffe nach OGC Simple Features / DE-9IM, mit einstellbarer Toleranz) |
| Create/Edit Features | | Eigene Layer anlegen, zeichnen und bearbeiten, mit Fangen an Stützpunkten und Kanten |
| Attribute | | Attribute ansehen, Felder bearbeiten und berechnen, Statistik als Grafik. Aktiv, sobald ein Vektorlayer im Contents Pane steht |
| Vector | **Puffer** | Umkreis um Punkte, Linien und Polygone, einzeln oder verschmolzen; negativ verkleinert Polygone |
| | **Zuschneiden** | Einen Layer mit Polygonen zuschneiden, innen oder aussen |
| | **Verschneiden** | Zwei Polygon-Layer kombinieren (Schnitt, Vereinigung, nur in einem der beiden), mit den Attributen beider |
| | **Auflösen** | Polygone mit gleichem Attributwert zusammenfassen |
| Analyse | **Data-Info** | Einen Datensatz anklicken: Quelle, Stand, Befliegung, Links zum STAC-Item |
| | **Info-XYZ** | Einen Punkt anklicken: Koordinaten (LV95, WGS 84) und Höhe (LN02) |
| | **Messen** | Strecke oder Fläche, jeder Wert mit seinem Bezugssystem (siehe [Methoden](#bezugssysteme-und-methoden)) |
| | **Swipe** | Links und rechts einer verschiebbaren Linie vergleichen, auf dem Globus und in 2D: je Seite alle eingeschalteten Layer frei kombinierbar, dazu eine einzelne Aufnahme |
| DEM | **Hillshade** | Reliefschattierung mit wählbarem Sonnenstand, auch multidirektional |
| | **Neigung & Exposition** | Neigung in Grad oder Prozent, Exposition in Grad |
| | **Höhenlinien** | Aus einem Höhenraster im Ausschnitt oder in einem Polygon |
| | **Höhenprofil** | Gelände und die DSM aller Jahre entlang einer Linie, mit Kennzahlen, PDF und CSV |
| | **Zonenstatistik** | Höhen, Fläche und Volumen in einem Polygon, auch gegen ein Referenz-DSM; Bericht als Pop-up und PDF mit Kennzahlen (NMAD, Perzentile), Histogramm, Anteilen je Höhenklasse, Karte und Methode |
| | **Rasterrechner** | Eigene Formel mit bis zu vier Rastern, z. B. `if(abs(A - B) > 1, A - B, nodata)` |
| | **Sichtbarkeit** | Was man von einem oder mehreren Punkten aus sieht, mit Erdkrümmung und Refraktion |
| | **Fliesswege & Einzugsgebiet** | Gerinne mit Ordnung nach Strahler; Einzugsgebiet zu einem gewählten Punkt |
| | **DSM-Qualität** | Prüft ein DSM gegen swissSURFACE3D, amtliche Fixpunkte und eigene GNSS-Punkte, mit QC-Bericht ([mehr](#dsm-qualität)) |
| PointCloud | **Punktwolke rastern** | DSM, tiefster oder mittlerer Punkt oder Punktdichte je Zelle |
| | **Bodenfilter (DTM)** | Gelände (DTM) aus einer Punktwolke ohne Klassen, dazu die Höhe von Bäumen und Gebäuden (nDSM) |
| | **Virtuelle Punktwolke** | Alle Punktwolken im Ausschnitt als VPC für QGIS und PDAL |
| | **Statistik, Querprofil** | Dichte, Höhen und Klassen in einem Polygon; Schnitt entlang einer Linie |
| TIN · 3D | **TIN aus Raster** | TIN aus einem DSM- oder DTM-Raster: wichtige Punkte nach VIP und/oder Z-Toleranz |
| | **TIN aus Punktwolke** | Dreiecksnetz (Delaunay) oder Thiessen-Polygone mit Schwellenwerten, auf Wunsch mit VIP-Auswahl: TIN, Höhenraster und Flächen als Layer |
| | **Edit TIN** | TIN mit Punkten, Bruchkanten und Polygonen ändern (hart/weich, Replace, Erase, Clip), mit Rückgängig |
| | **3D-Splatting** | Jeder Punkt als kleine, ausgerichtete Scheibe: die Punktwolke als geschlossene Oberfläche, ohne Dreiecksnetz |
| | **3D-Kantenmodell** | Die Kanten eines Objekts als Linien im Raum, verdeckte Kanten sichtbar |
| | **3D-BRep** | Ebene, geschlossene Polygone mit gemeinsamen Kanten und Ecken, auf Wunsch als geschlossener Körper mit Volumen |
| Change | **Co-Registrierung** | Ein Höhenmodell in Lage und Höhe auf ein zweites ausrichten, bevor man sie vergleicht |
| | **DSM-Differenz** | DSM-1 minus DSM-2 (DoD) als temporärer Layer: zwei Befliegungen, swissALTI3D, swissSURFACE3D oder eigene Raster |
| | **Volumen mit Unsicherheit** | Volumenänderung in einem Polygon mit 95-%-Bereich |
| | **Änderungsflächen** | Findet und umrandet, was sich verändert hat, mit Fläche und Volumen je Polygon |
| | **Punktwolken vergleichen (M3C2)** | Zwei Punktwolken direkt vergleichen, senkrecht zur Oberfläche; für steile Wände und Überhänge |
| | **Gletscher-Massenbilanz** | Gletscher: Höhen- und Massenänderung je Höhenstufe, in m Wasseräquivalent |
| | **Punkt-Höhen-Zeitreihe** | Höhe eines Punkts in allen Befliegungen, mit Trend (Sen) und Signifikanz |
| | **4D Data Cube** | Aufnahmen mehrerer Jahre als Würfel aus Lage, Wert und Zeit: Animation, Änderung, Trend, Volumen, Bericht, Export als NetCDF ([mehr](#4d-data-cube)) |
| Sim | **Hochwasser** | Wasser aus Quellen oder Regen über einem Höhenmodell: Tiefe, Geschwindigkeit, Intensität, Ankunftszeit |
| | **Bergsturz** | Fels- oder Gletscherabbruch: Reichweite, Mächtigkeit, Geschwindigkeit, Ablagerung, 3D-Animation |
| Workflow | **Rezept** | Rechenschritte aufnehmen und mit anderen Eingängen wiederholen |
| | **Neue Befliegungen** | Gebiete beobachten; meldet neue Aufnahmen von swisstopo |
| Layout | **Karte erstellen** | Druckbare Karte (A4/A3) mit LV95-Koordinatennetz, als PDF |
| | **Ereignisdossier** | Ein Klick: Bilder vorher und nachher, Höhenänderung, Profil und Volumen als PDF |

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

**Kontext.** Das Register rechts erklärt jeden eingeschalteten Layer: was er zeigt, seine Einträge
(Ergebnisse, Zeichnungen, Importe) mit Eingabe, Methode und Bezugssystem, den aktuellen Stand mit
Legende und die passenden Werkzeuge. Von dort geht es direkt zu «Auf Layer zoomen»,
«Symbolisierung» und «Eigenschaften».

**Editieren beenden.** Ein zweiter Klick auf *Start Editing* beendet die Sitzung. Wurde etwas geändert,
fragt die App «Edits speichern?»: *Speichern* behält die Änderungen, *Verwerfen* stellt den Layer
so her, wie er beim Start war. Esc führt zurück zum Editieren.

**Panes.** Die Breite lässt sich am Rand ziehen; geschlossene Register am rechten Rand lassen
sich verschieben.

Die Farbstufen eines DSM-DIFF (Anzahl, Grenzen, Farben) lassen sich im Pane «Symbology»
einstellen. Der Bericht der Zonenstatistik wählt seine Stufen selbst nach der Verteilung der Werte; Karte,
Histogramm und Tabelle tragen dieselben Farben.

Die Statusleiste zeigt die Koordinaten des Mauszeigers: mit der Basemap swisstopo 3D über
der Schweiz in LV95 mit LN02-Höhe, sonst in WGS 84.

### STAC-Suche

Jeder Anbieter nennt und ordnet seine Daten anders. Die STAC-Suche macht daraus **eine** Liste:

- **Ein Wort genügt.** DEM, DSM, DOM, DTM, DGM, DHM, Höhenmodell, Oberflächenmodell, Geländemodell
  und Terrainmodell gelten als derselbe Begriff und liefern dieselben Collections. Ebenso
  Orthophoto, Orthofoto, Luftbild und DOP, in Einzahl oder Mehrzahl. Der Name, den ein Anbieter
  gewählt hat, spielt keine Rolle.
- **Nur, was da ist und sich zeigen lässt.** Gelistet sind Collections mit Daten im Umkreis der
  Karte, die sich als Layer öffnen lassen. Die App prüft das im Hintergrund; die Liste passt sich
  an, bis alle Anbieter geprüft sind (je nach Verbindung wenige Minuten).
- **Nach Thema geordnet, das Nächste zuerst:** Geländemodelle, Oberflächenmodelle, Punktwolken,
  Orthophotos, Naturgefahren, Gletscher und weitere.
- **Filter** nach Datenformat (GeoTIFF/COG, COPC, Shapefile, GeoJSON, KML), Anbieter und Zeitraum.
- **Gebiet:** Kartenausschnitt oder gezeichneter Perimeter. Liegt im Ausschnitt nichts, sucht die
  App im Umkreis weiter.
- **Auskunft vor dem Laden:** Mit der Maus über einer Collection erscheinen Auflösung (GSD),
  Zeitraum, Format und Lizenz.
- **Direkt als Layer:** Assets lassen sich in jeder EPSG laden, mit Rückfrage zum
  Projektionswechsel. Fehlt der EPSG-Code in der Datei, wird er erkannt oder erfragt.
- **Eigener Katalog:** Die Adresse eines weiteren STAC-Katalogs lässt sich von Hand eingeben.

Auswahl der Anbieter: swisstopo, Kanton Bern, Kärnten, Niedersachsen, EODC (Österreich), Finnland,
Kanada, Neuseeland, Polar Geospatial Center, OpenTopography, Planetary Computer, Earth Search,
Copernicus Data Space, NASA LP DAAC, DLR und OpenAerialMap. Manche Kataloge sind zeitweise nicht
erreichbar oder lassen Zugriffe aus dem Browser nicht zu; deren Daten fehlen dann.

### Hochwasser

Wasser breitet sich in einem Perimeter über ein Höhenmodell aus.

1. **Höhenmodell und Perimeter** wählen oder zeichnen.
2. **Wasser:** Quellen in der Karte setzen, Regen auf den ganzen Perimeter oder beides.
   Zufluss und Regen lassen sich aus **aktuellen Messwerten** übernehmen: Abfluss der
   BAFU-Stationen, Regenmesser und Niederschlagsradar von MeteoSchweiz. Gelistet sind die
   Stationen im Perimeter; mit der Maus darüber blinkt die Station in der Karte. Die Messwerte
   sind ungeprüfte Rohdaten und lassen sich mit einem Faktor vergrössern.
3. **Simulation starten.** Ergebnis: Verlauf der Tiefe (abspielbar), grösste Tiefe und
   Geschwindigkeit, Intensität und Ankunftszeit, dazu ein Bericht mit PDF und CSV.

Ein Oberflächenmodell enthält Brücken als Dämme. **Durchlass oder Brücke öffnen** senkt das Modell
dort mit zwei Klicks auf das Bachbett ab.

*Methode:* volle zweidimensionale Flachwassergleichungen (finite Volumen, HLL-Löser nach Toro
2001; Sohle nach Chen & Noelle 2017), Reibung nach Manning-Strickler, höchstens 16 Mio. Zellen.
Jede Zelle trägt eine Quellhöhe, nie einen Wert aus einer Pyramidenstufe. Nicht berücksichtigt
sind Kanalisation, Geschiebe, Schwemmholz, Erosion und Dammbrüche.

### Bergsturz

Eine Masse löst sich aus einem gezeichneten Abbruchgebiet und fliesst ins Tal.

- **Eingaben:** Abbruchgebiet, mittlere Dicke oder Volumen und Art der Masse (Fels, Fels und Eis,
  Fels auf trockenem Felsuntergrund). Der Perimeter ergibt sich von selbst aus der Reichweite
  oder wird gezeichnet.
- **3D-Animation** auf dem Globus mit Sturzmasse, rollenden Blöcken und Staubwolken. Die Masse
  trägt in der Schweiz die Farben von SWISSIMAGE am Ort des Abbruchs.
- **Ergebnis:** Mächtigkeit, Geschwindigkeit, Ankunftszeit und Ablagerung als Layer, dazu ein
  Bericht mit Fahrböschung, Karten und PDF.

*Methode:* Flachwassergleichungen mit Reibung nach Voellmy (Hergarten & Robl 2015); Reibungswerte
aus der Literatur, für Fels nach Hungr & Evans (1996). Blöcke und Staub dienen nur der Darstellung.

> **Beide Simulationen sind Abschätzungen ohne Kalibrierung** und ersetzen weder eine amtliche
> Gefahrenkarte noch ein Gutachten.

### Simulieren ausserhalb der Schweiz

Beide Simulationen rechnen mit jedem Höhenraster, das als Layer geladen ist:

1. Karte auf das Gebiet schieben und in der **STAC-Suche** «Höhenmodell» eingeben.
2. Eine Collection wählen, suchen und das nächste Item **als Layer** zeigen.
3. **Hochwasser** oder **Bergsturz** öffnen; das Raster steht in der Auswahl *Höhenmodell*.

Ausserhalb der Schweiz rechnet die App in der passenden UTM-Zone. Geprüft am 29.12.2026:

| Gebiet | Höhenmodell | Auflösung | Simulation |
|---|---|---|---|
| Himalaya (Indien) | Copernicus DEM GLO-30, Planetary Computer | 30 m | Bergsturz |
| Norwegen | ArcticDEM, Polar Geospatial Center | 2 m | Bergsturz |
| Anden (Peru) | Copernicus DEM GLO-30, OpenTopography | 30 m | Hochwasser |
| Colorado (USA) | USGS 3DEP, Planetary Computer | 10 m | Hochwasser |
| Mount Kenya | ALOS World 3D, OpenTopography | 30 m | Hochwasser |
| Neuseeland | ALOS World 3D, OpenTopography | 30 m | Hochwasser |

- **Die Auflösung entscheidet.** 30 m genügen für einen grossen Bergsturz oder ein breites Tal,
  nicht für einen Bach oder ein Quartier.
- Die weltweiten Modelle sind meist **Oberflächenmodelle**: Wald und Häuser wirken wie Gelände.
- Eine Rechnung nutzt **ein** Raster; das Gebiet muss darin liegen. Weltweite Modelle sind in
  Kacheln von 1° × 1° geteilt.
- Aktuelle Messwerte und die Karten im Bericht gibt es nur in der Schweiz. Kennzahlen, Diagramme,
  Layer und 3D-Animation gibt es überall.

### Aufbau der Werkzeuge

Alle Werkzeuge sind gleich aufgebaut: Name und Beschreibung, dann **Eingabe** (Layer, Gebiet,
Punktklassen), **Einstellungen**, **Ergebnis** (Name, Transparenz) und **Erweiterte Einstellungen**. Im
Bereich **Werkzeuge** und im Pop-up stehen dieselben Einstellungen. Fährt die Maus über den Namen einer
Einstellung, erscheint ihre Erklärung. Dazu gilt überall:

- Jeder Abschnitt lässt sich zuklappen. **Erweiterte Einstellungen** sind anfangs zu; ihr Titel nennt, wie
  viele es sind und wie viele geändert wurden. Mit den Vorgaben rechnet jedes Werkzeug.
- Ein leeres Feld sagt in grauer Schrift, was dann gilt («automatisch», «keine Grenze», «wie der Eingang»).
- Fortschritt, Meldung und Knöpfe bleiben unten sichtbar. Fehlt noch etwas, steht dort der nächste Schritt.
- **Abbrechen** beendet eine Rechnung, ohne das Formular zu schliessen.

### Stapelverarbeitung (Batch)

Der Knopf **Stapelverarbeitung (Batch)** oben im Werkzeug öffnet eine Tabelle mit einer Zeile je
Berechnung. Es gibt ihn bei den Werkzeugen, die ohne weitere Klicks in die Karte rechnen (Vector, DEM ohne
Höhenprofil, PointCloud ohne Querprofil und VPC, TIN · 3D ohne Edit TIN, Change ohne Zeitreihe und Data Cube).

- **Zeilen anlegen:** Das Listensymbol im Spaltenkopf öffnet eine Auswahl; je angekreuztem Wert entsteht
  eine Zeile. Auf Wunsch wird jeder neue Wert mit allen Zeilen kombiniert, z. B. 3 Raster × 5 Polygone.
  Der Pfeil daneben schreibt den Wert der ersten Zeile in alle übrigen. Höchstens 100 Zeilen.
- **Für alle Zeilen** gelten die «Umgebungen» (Rechensystem, Resampling, Fangraster, gültige Werte, je nach
  Werkzeug) und die weiteren Einstellungen unter der Tabelle, dazu ein Text vor jedem Ergebnisnamen.
- **Rechnen:** Die Zeilen laufen nacheinander, mit demselben Code wie ein einzelner Lauf. Ein Fehler betrifft
  nur seine Zeile. Geänderte und fehlgeschlagene Zeilen rechnen beim nächsten Start neu, fertige nicht.
- **Kennzahlen als CSV** schreibt die Kennzahlen aller Zeilen in eine Tabelle, bei der Zonenstatistik
  z. B. Fläche, Mittel und Volumen je Polygon.

Polygone müssen vorher gezeichnet sein; «Listen neu lesen» holt später gezeichnete dazu. Der Stapel gilt,
bis das Fenster geschlossen wird, und steht nicht in der Projektdatei.

### Perimeter und Ergebnisse

- **Zuschneiden:** Jedes Werkzeug, das Raster oder Punktwolken flächig auswertet, bietet die
  Polygone aus dem Contents Pane und das Zeichnen eines neuen Perimeters an. Gerechnet und
  ausgegeben werden nur Daten innerhalb des Polygons.
- **Gezeichnete Perimeter sind Layer:** Die App fragt nach einem Namen und legt den Perimeter unter
  *Temporäre Layer › Zeichnungen* ab. Dort lässt er sich umbenennen, bearbeiten, exportieren und
  in jedem anderen Werkzeug wieder verwenden. Beim Wählen leuchtet er kurz auf; danach gilt seine
  Symbolisierung, auch «Kein Umriss» (nur Fläche).
- **Ergebnisse** stehen je Rechnung in einer eigenen Gruppe **Analyse-*Name*** und lassen sich wie
  jeder Layer symbolisieren und exportieren. Sie bleiben für die Sitzung oder, mit
  *Projekt speichern unter*, in der Projektdatei.

### DSM-Qualität

Prüft, wie genau ein Oberflächenmodell ist (Ribbon ▸ DEM). Das DSM bleibt unverändert; einen
gefundenen Versatz behebt die Co-Registrierung.

1. **DSM zu prüfen** und **Referenz** wählen. Vorgabe: die neuste Befliegung gegen swissSURFACE3D.
2. **Kontrollflächen** wählen:
   - *Automatisch (offenes Gelände):* alle Zellen, in denen swissSURFACE3D und swissALTI3D höchstens
     0.2 m auseinanderliegen, bis 40° Neigung. Zellen weiter als 5 × NMAD vom Median gelten als
     verändertes Gelände oder grobe Fehler und werden getrennt ausgewiesen. Gut für einen Überblick.
   - *Eigene Polygone:* beliebig viele Flächen auf unverändertem Boden, jede mit eigenen Kennzahlen.
     Hier zählen auch Ausreisser. Für eine Abnahme die richtige Wahl.
3. **Kontrollpunkte:** Die amtlichen Fixpunkte (LFP1, LFP2, HFP1, HFP2) lädt das Werkzeug selbst.
   Eigene **GNSS-Punkte** kommen aus einer Textdatei mit Name, Ost, Nord und Höhe (LV95 oder WGS 84,
   Höhe in **LN02**); Trennzeichen und Spalten werden erkannt.
4. Auf Wunsch eine **Toleranz** eingeben. Der Bericht sagt dann «erfüllt» oder «nicht erfüllt»: 95 % der
   Abweichungen müssen darunter liegen, in jeder Kontrollfläche und an den Kontrollpunkten.

Der Bericht (Fenster, PDF, CSV) enthält Median, Mittel, RMSE, Standardabweichung, NMAD, 68.3-%- und
95-%-Wert (Höhle & Höhle 2009), Lageversatz und Kippung (Nuth & Kääb 2011, nur gemessen), Genauigkeit nach
Hangneigung, Abdeckung, Aufnahmedatum des DSM und Jahr der Referenzkacheln. Kontrollpunkte und
Höhendifferenz lassen sich als Layer ablegen.

- **Ungeeignete Punkte** werden markiert und zählen nicht: Bolzen in Mauern, Pfeiler und Türme, Boden
  steiler als 20° oder unebener als 0.15 m.
- **Grosse Gebiete** werden mit gleichmässig verteilten Feldern in Originalauflösung geprüft. Gröbere
  Zellen würden das Rauschen wegmitteln und das DSM zu gut aussehen lassen.
- **Grenzen:** swissSURFACE3D ist selbst nur auf rund ±0.1 m (Höhe) und ±0.2 m (Lage) genau (1 σ), und seit
  seiner Aufnahme kann sich der Boden verändert haben. Für eine statistisch belastbare Punktprüfung
  verlangt der ASPRS-Standard mindestens 30 geeignete Punkte; im Gebirge gibt es oft weniger Fixpunkte.

### Veränderung auswerten

Empfohlene Reihenfolge: **Co-Registrierung** → **DSM-Differenz** oder **Änderungsflächen** →
**Volumen mit Unsicherheit** oder **Gletscher-Massenbilanz**. Jedes Werkzeug kann das Ausrichten auch selbst übernehmen
(«Zuerst co-registrieren»). Alle liefern einen Bericht mit Methode und Quellen als PDF.

- **Stabiles Gelände:** Daraus misst das Werkzeug Versatz und Genauigkeit. «Automatisch» nimmt, was sich
  nicht verändert hat; sicherer ist ein Polygon auf Fels oder einer Strasse.
- **Zellgrösse:** Grosse Gebiete rechnen mit gröberen Zellen; das Ergebnis nennt die Grösse. Ein kleineres
  Polygon ergibt feinere Zellen.
- **Grenzen:** Ein Oberflächenmodell zeigt auch Bäume, Schnee und Fahrzeuge. Verlust und Zuwachs am
  selben Ort heben sich auf.

| Werkzeug | Methode |
|---|---|
| Co-Registrierung | Nuth & Kääb (2011), auf stabilem Gelände, mit Ausreisserfilter |
| Volumen mit Unsicherheit | Nachweisgrenze (Wheaton et al. 2010), räumlich korrelierte Fehler (Rolstad et al. 2009; Hugonnet et al. 2022) |
| Änderungsflächen | Zellen über der Nachweisgrenze, über Kanten verbunden und umrandet |
| M3C2 | Lague, Brodu & Leroux (2013) |
| Massenbilanz | Dichte 850 ± 60 kg/m³ (Huss 2013); unter 5 Jahren ist diese Annahme unsicher |
| Bodenfilter | SMRF (Pingel, Clarke & McBride 2013) |
| Fliesswege | Senken füllen (Priority-Flood, Barnes et al. 2014), D8, Ordnung nach Strahler |

### Ereignisdossier

Zwei Höhenmodelle und ein Polygon um das Ereignis wählen, **Dossier erstellen**. Es enthält
Zusammenfassung, Luftbild vorher und nachher, Höhenänderung, Längsprofil, Volumen mit ±-Bereich und
die grössten Änderungsflächen. Bilder und Profillinie wählt das Werkzeug selbst; beides lässt sich ändern.
Ohne Luftbild in der Nähe entsteht das Dossier ohne dieses Bild.

### Rezept und neue Befliegungen

- **Aufnehmen:** «Neue Aufnahme», dann mit den Werkzeugen rechnen wie gewohnt. Jede fertige Rechnung wird ein
  Schritt; Ergebnisse, die ein späterer Schritt braucht, sind verknüpft.
- **Wiederholen:** Nur die Eingänge neu wählen. Gibt es im selben Gebiet eine neuere Befliegung, ist sie
  vorgeschlagen (2024 − 2023 wird 2025 − 2024). Ein Text vor jedem Namen hält die Läufe auseinander.
- **Neue Befliegungen:** Ein Gebiet beobachten. Nach dem Start, höchstens alle 12 Stunden, prüft Tell’s Auge
  GLAMOS, Rapid Mapping, swissALTI3D, swissSURFACE3D und SWISSIMAGE. Neues steht als Zahl am Symbol.
- Rezepte stehen im Browser und in der Projektdatei, beobachtete Gebiete nur im Browser. Angefragt wird
  allein der STAC-Dienst von swisstopo, mit dem Rechteck des Gebiets.

### 4D Data Cube

Stapelt Aufnahmen desselben Orts auf ein gemeinsames Zellraster. Jede Zelle wird zur Zeitreihe:
Lage (x, y), Wert (z) und Zeit (t).

- **Assets:** Zur Wahl steht, was die eingeschalteten Layer im Kartenausschnitt haben, auch nur
  angeschnitten: DSM-Raster und Orthophotos der Spezialbefliegungen, SWISSIMAGE seit 1931, eigene
  Raster mit Datum. «Eines pro Jahr» wählt je Jahr eine Aufnahme in ähnlicher Jahreszeit.
- **Wert je Zelle:** Höhe (Schmelze, Zuwachs, Volumen) oder ein Bildwert (Helligkeit, Grünanteil,
  Verhältnis Blau/Rot, mit Infrarot NDVI und NDWI).
- **Stabile Fläche (empfohlen):** Fels oder eine Strasse, wo sich nichts ändert. Daraus misst das
  Werkzeug den Versatz zwischen den Aufnahmen in Höhe und Lage und die wirkliche Genauigkeit. Ohne
  sie gilt eine angenommene Genauigkeit, und die Unsicherheit der Mittelwerte ist viel grösser.
- **Fliessgeschwindigkeit (Option):** Das Werkzeug sucht das Muster der Oberfläche (Spalten, Schutt,
  Moränen) in der nächsten Aufnahme wieder und gibt die waagrechte Geschwindigkeit in m/Jahr mit
  Richtung aus: für Gletscher, Blockgletscher oder Rutschungen, aus Luftbildern (auch schwarzweiss)
  oder aus Höhenmodellen. Wo Schnee oder Schmelze das Muster verändert hat, bleibt die Stelle leer.
- **Im Map-Viewer:** Zeitscheiben mit Datum abspielen («Im Map-Viewer abspielen» wechselt zur Karte); Ergebnisse als Layer, z. B. Änderung, Trend,
  Signifikanz, Zeitpunkt der stärksten Änderung, Fliessgeschwindigkeit und Fliessrichtung (Pfeile).
- **Register «Data Cube – NAME»:** die Oberfläche, die sich im Lauf der Zeit verändert, oder der
  Raum-Zeit-Würfel. Ein Klick auf eine Zelle zeigt Zeitreihe, Trend und Schnitt durch alle Jahre.
- **Export:** Bericht (PDF), Tabellen (CSV), NetCDF nach CF 1.8, GeoTIFF mit einem Band pro
  Zeitpunkt, Video.

| Frage | Methode |
|---|---|
| Ist die Änderung einer Zelle echt? | Nachweisgrenze 95 % aus der stabilen Fläche (NMAD; Höhle & Höhle 2009) |
| Wie genau ist das Gebietsmittel? | Fehler mit Korrelationslänge (Rolstad et al. 2009) |
| Lageversatz zwischen zwei DSM | Nuth & Kääb (2011) |
| Fliessgeschwindigkeit | Normierte Kreuzkorrelation (Kääb & Vollmer 2000; Heid & Kääb 2012), Wahl des Treffers mit den Nachbarn, Median-Test (Westerweel & Scarano 2005) |
| Trend und Signifikanz je Zelle | Theil-Sen und Mann-Kendall, Falscherkennungsrate über alle Zellen (Wilks 2016) |

Grenzen: Luftbilder sind nicht radiometrisch kalibriert, ihre Werte sind Hinweise und keine
Messungen. SWISSIMAGE zählt nur dort, wo im gewählten Jahr wirklich geflogen wurde.
Die Fliessgeschwindigkeit ist ein Mittel über den Zeitraum zwischen zwei Aufnahmen; Fehler des
Orthofotos auf stark verändertem Gelände können an steilen Hängen Bewegung vortäuschen.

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
- Lässt sich eine Quelle nicht lesen, entsteht das Profil mit den übrigen; die fehlenden werden genannt.
- **Export:** PDF (A4 quer, direkt erzeugt, ohne Druckdialog) und CSV (Semikolon, UTF-8), über das
  gemeinsame Export-Pop-up.

### DSM-Differenz

DSM-1 minus DSM-2 auf einem gemeinsamen Raster («DEM of Difference»), in der Schweiz in LV95, sonst
in UTM.

- **Raster:** Zellgrösse 0.5 bis 20 m (Vorgabe: die feinste mit höchstens 64 Mio. Zellen).
  In der Originalauflösung gilt das Gitter des DSM und nichts wird interpoliert, sonst
  Vielfache der Zellgrösse; Ergebnisse verschiedener Läufe sind also deckungsgleich.
- **Abtastung:** je COG die Übersichtsstufe passend zur Zellgrösse, bilinear in der
  Zellmitte.
- **Darstellung:** feste Klassen 1, 2, 3, 5, 7, 10, 20 und 50 m; |Δh| < 1 m bleibt
  durchsichtig. Rot = DSM-1 tiefer (z. B. Gletscherschwund), Grün = höher (ColorBrewer
  «Reds»/«Greens»).
- **Export:** über das gemeinsame Export-Pop-up, z. B. COG oder GeoTIFF mit World-File (`.tfw`).
- Eine Nachweisgrenze (Level of Detection) ist nicht abgezogen; siehe Wheaton et al. (2010).

### TIN

**Aus einem Höhenraster** («TIN aus Raster»). Nicht jede Zelle wird ein Punkt des Netzes, sondern
nur die wichtigen; beide Verfahren lassen sich kombinieren:

- **VIP** (Very Important Points): Eine lokale Regression schätzt die Höhe jeder Zelle aus ihren
  Nachbarn. Weicht die tatsächliche Höhe um mindestens den Schwellenwert ab, kommt der Punkt ins
  TIN. Leer = automatisch, die wichtigsten 10 %. Nach Chen & Guevara (1987).
- **Z-Toleranz:** Punkte kommen dazu, bis das TIN nirgends weiter als die Toleranz vom Raster
  abweicht (Greedy Insertion nach Garland & Heckbert 1995), wie «Raster To TIN» in ArcGIS Pro.
- **Grenzen:** Vorgabe höchstens 1 500 000 Punkte, möglich sind 4 Mio. Das Ergebnis nennt die
  erreichte Abweichung (RMSE und Maximum) gegenüber dem Raster.

**Aus einer Punktwolke** («TIN aus Punktwolke») entsteht ein Dreiecksnetz (**Delaunay**) oder ein
Netz aus **Thiessen-Polygonen** (Voronoi). VIP lässt sich auch hier zuschalten. Schwellenwerte für Kantenlänge, Neigung, Ausreisser und
Höhentoleranz halten falsche Dreiecke fern, z. B. über Lücken oder am Rand. Ausgegeben werden ein
Höhenraster und, bis 200 000 Flächen, die Dreiecke bzw. Zellen als Layer, exportierbar auch als
3D-Shapefile. Gelesen wird etwas über den Perimeter hinaus, damit das Netz am Rand stimmt.

**TIN verbessern** (optional, bei beiden Werkzeugen): Linien, Punkte und Polygone haben je ein eigenes
Feld. Alle, einzelne oder keine lassen sich wählen, aus einem Layer oder gezeichnet, auch mehrere je Art.

- **3D:** Es gelten die Höhen der Stützpunkte. **2D:** Höhe eingeben oder aus einem Attributfeld
  nehmen. Sind in einem Layer beide gemischt, gilt die eingegebene Höhe nur für die Features ohne
  eigene. Eine Höhe 0 an allen Stützpunkten zählt als 2D.
- **Linien** werden Bruchkanten, **Punkte** weitere Knoten.
- **Polygone** korrigieren: **Replace** (konstante Höhe, z. B. See), **Erase** (Loch), **Clip** (nur das
  Innere behalten) oder Umriss als Bruchkante.
- Eine Wasserfläche füllt auch Lücken, etwa wo der Laser vom Wasser nicht zurückkam, und wird mit
  dem Ufer verbunden. Zugeschnitten wird erst danach.

Höhen in Dateien bleiben beim Import erhalten (GeoJSON, KML/KMZ, GPX, Shapefile Z).

**Symbology.** Ein TIN ist ein eigener Layer unter «Temporäre Layer». Vier Teile lassen sich einzeln
einschalten und einstellen:

| Teil | Darstellen nach |
| --- | --- |
| **Punkte** | einfach oder nach Höhe |
| **Höhenlinien** | einfach oder nach Höhe, mit Äquidistanz, Zähllinien und Beschriftung |
| **Kanten** | einfach oder nach Kantentyp (hart, weich, Rand) |
| **Oberfläche** | einfach, Höhe, Neigung, Exposition oder Kennwerte, mit Schattierung |

Bei Klassen sind Methode (Jenks, Quantile, gleiche oder feste Intervalle, Standardabweichung,
manuell), Anzahl, Farbschema und jede Klassengrenze wählbar.

### Edit TIN

Verbessert ein TIN aus dem Contents Pane mit denselben drei Feldern: Linien, Punkte und Polygone,
einzeln oder zusammen, gezeichnet oder aus einem Layer. **Übernehmen** rechnet alles Gewählte in einem
Schritt und wählt es danach ab; **Rückgängig** nimmt den Schritt zurück und wählt es wieder, zum
Anpassen. Ein Höhenraster, das zum TIN gehört, wird nachgeführt.

| Mit | Bearbeitung |
| --- | --- |
| **Punkten** | Punkte mit Höhe einfügen, Höhe ändern, Punkte löschen |
| **Linien** | Bruchkante, **hart** (scharfer Knick) oder **weich** (sanfter Übergang) |
| **Polygonen** | **Replace** (konstante Höhe, z. B. See), **Umriss als Bruchkante**, **Erase**, **Clip**, Kennwert zuweisen, Punkte im Innern löschen |

Punkte, Linien und Polygone dürfen 2D sein: Dann fragt das Werkzeug nach der Höhe. Sie kommt aus
der Geometrie, einem Attributfeld, einer eingegebenen Zahl, einem Versatz oder dem
TIN selbst, bei Wasserflächen auch als tiefste Höhe am Umriss.

### Punktwolken in 3D: Splatting, Kantenmodell, BRep

Drei Werkzeuge des Themas «TIN & 3D-Modelle» zeigen eine Punktwolke als 3D-Objekt auf dem Globus. Gerechnet
wird im Ausschnitt, für die ganze Punktwolke oder streng innerhalb eines Polygons. Farben und
Darstellung lassen sich nachher unter *Symbology* ändern. Die 2D-Karte zeigt die Ansicht von oben.

| | Zeigt | Geeignet für | Export |
| --- | --- | --- | --- |
| **3D-Splatting** | jeden Punkt als Scheibe, so gross und so geneigt wie seine Umgebung | eine Ansicht wie eine Oberfläche, ohne Modell zu rechnen | PLY |
| **3D-Kantenmodell** | Kanten, an denen die Oberfläche knickt, und den Rand | Form und Struktur, auch hinter dem Objekt | Linien mit Höhe |
| **3D-BRep** | ebene Flächen: Dächer, Wände, Böschungen | Flächenmasse, Nachbarschaften, Volumen | CityJSON 2.0, OBJ, Tabelle der Flächen (CSV) |

- **3D-Splatting:** Grösse und Neigung jeder Scheibe kommen aus den nächsten Nachbarn
  (Hauptkomponentenanalyse). Die Farbe stammt aus den RGB-Werten der Punkte oder dem Orthofoto
  derselben Befliegung, sonst aus SWISSIMAGE; wählbar sind auch Höhe und Klasse. Nach Zwicker et al. (2001) und Botsch et al. (2005).
- **3D-Kantenmodell:** Der kleinste Knick zwischen zwei Dreiecken eines TIN bestimmt, welche Kanten
  erscheinen. Verdeckte Kanten sind schwächer gezeichnet oder ausgeblendet.
- **3D-BRep** (Boundary Representation): Dreiecke eines TIN werden zu Flächen zusammengefasst, solange
  sie innerhalb der Toleranz eben sind (Garland, Willmott & Heckbert 2001; Attene et al. 2006). Danach
  werden die Grenzen begradigt und die Ecken auf den Schnitt der Flächen gesetzt. Nachbarn teilen
  dieselbe Kante, es entstehen keine Spalten. Wände am Rand und eine Grundfläche schliessen die Hülle;
  nur dann nennt das Ergebnis ein Volumen.
- **Grenze:** Kantenmodell und BRep beruhen auf einem TIN mit einer Höhe je Lage (2.5D). Überhänge und
  das Innere von Gebäuden fehlen, Fassaden werden leicht schräg.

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
  Ausserhalb der Schweiz stehen Länge und Fläche auf dem Ellipsoid und in UTM, ohne Höhen.
- **Höhenlinien:** Marching Squares, blockweise in voller Auflösung; Linien über Blockgrenzen werden
  verbunden. Anzahl je Stufe gleich wie `gdal_contour`.
- **Punktwolke rastern:** Gelesen werden alle Punkte des Gebiets; ausgedünnt wird nur auf Wunsch oder über
  der Höchstzahl, und dann mit Hinweis.

### Warum kein GDAL/OSGeo4W nötig ist

Die App läuft ganz im Browser (JavaScript). GDAL und PDAL werden weder mitgeliefert noch
online aufgerufen. Stattdessen:

- **COG und GeoTIFF:** ein eigener, schlanker Leser (`tells-eye-view/src/data/cogReader.js`,
  `chunkTiff.js`): Kacheln oder Streifen, LZW, Deflate, JPEG, PackBits oder unkomprimiert, 1 bis
  64 Bit, beliebig viele Bänder, mit oder ohne Übersichten, Georeferenz aus der Datei oder dem
  World-File. Nicht lesbar sind ZSTD, LERC, WebP und gedrehte Bilder; die App meldet das.
- **COPC/LAZ:** die Bibliotheken [`copc`](https://github.com/connormanning/copc.js) (MIT) und
  [`laz-perf`](https://github.com/hobuinc/laz-perf) (Apache 2.0, als WebAssembly).
- **Transformationen:** eigene Umsetzung der swisstopo-Formeln (siehe oben) statt PROJ.
- **Gelände entlang einer Linie:** Profildienst `api3.geo.admin.ch`.

Der Preis: Die eigenen Leser können weniger als GDAL. Wer ganze Datensätze umrechnen will, nimmt
weiterhin GDAL/PDAL; dafür gibt es den Skript-Export.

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

Danach `bat\TellsAuge.bat` doppelklicken. Der erste Start legt im Projektordner die Verknüpfung
**`Tell's Auge`** mit dem App-Icon an, die sich auch auf den Desktop kopieren lässt. (Sie speichert
absolute Pfade und ist darum nicht im Repo. Nach dem Verschieben des Ordners entsteht sie beim
nächsten Start neu; von Hand: `bat\Verknuepfung-erneuern.bat`.)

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
*Einstellungen › Allgemein* abschalten; dort lässt sich auch die Oberfläche von hell auf dunkel
umstellen und die Darstellung der LV95-Koordinaten (Nachkommastellen, Trennzeichen) wählen. Ein Neuladen behält die eigene Layer-Wahl, ein geteilter Link seinen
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
5. **Daten suchen:** In der **STAC-Suche** «Höhenmodell» oder «Luftbild» eingeben, eine Collection
   wählen und ein Asset als Layer laden, auch ausserhalb der Schweiz.
6. **Simulieren:** **Hochwasser** öffnen, einen Perimeter um ein Dorf zeichnen, eine Quelle in den
   Bach setzen und die Simulation starten.
7. **Weitergeben:** Profil als PDF, Differenz als COG, Karte über **Karte erstellen**,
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
├─ Tell's Auge               Verknüpfung (legt der erste Start an)
├─ README.md                 diese Datei
├─ bat/
│  ├─ TellsAuge.bat          Startskript (ruft main/main.py)
│  └─ Verknuepfung-erneuern.bat
├─ docs/bilder/              Bilder dieser Datei
├─ ico/TellsAuge.ico         Icon der Verknüpfung
├─ main/main.py              Launcher (Konfiguration oben in der Datei)
├─ stac/stac_bridge.py       lokale Brücke zum STAC-Monitor
├─ stac-monitor/             STAC-Monitor (eigenes Tool, auch als Tkinter-GUI nutzbar)
├─ tells-eye-view/           die App: Mod von God's Eye View (Vue 3, CesiumJS, Vite)
│  ├─ src/geoprocessing/     Höhenprofil, DSM-Differenz, Swipe, Messen, Export
│  ├─ src/gisTools/          STAC-Suche, Raster- und Punktwolken-Werkzeuge, TIN und Edit TIN, Zonenstatistik
│  ├─ src/dataCube/          4D Data Cube: Zeitreihen je Zelle, 3D-Ansicht, Bericht, NetCDF
│  ├─ src/simulation/        Hochwasser und Bergsturz (Rechenkern für CPU und GPU)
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
- Toro, E. F. (2001): *Shock-Capturing Methods for Free-Surface Shallow Flows.* Wiley.
- Chen, G. & Noelle, S. (2017): A new hydrostatic reconstruction scheme based on subcell
  reconstructions. *SIAM Journal on Numerical Analysis* 55(2), 758–784.
- Hergarten, S. & Robl, J. (2015): Modelling rapid mass movements using the shallow water
  equations in Cartesian coordinates. *Natural Hazards and Earth System Sciences* 15, 671–685.
- Hungr, O. & Evans, S. G. (1996): Rock avalanche runout prediction using a dynamic model.
  *Proc. 7th International Symposium on Landslides*, 233–238.
- Brewer, C. A. (2003): ColorBrewer, [colorbrewer2.org](https://colorbrewer2.org).
- STAC Specification 1.0.0, [stacspec.org](https://stacspec.org); COPC 1.0,
  [copc.io](https://copc.io); OGC Cloud Optimized GeoTIFF Standard (2023).

### Weiterführend

- STAC-Monitor: [`stac-monitor/README.md`](stac-monitor/README.md)
- Original-README mit allen Funktionen des Originals: [`tells-eye-view/README.md`](tells-eye-view/README.md)
- Technischer Stand der App: [`tells-eye-view/docs/CURRENT-STATE.md`](tells-eye-view/docs/CURRENT-STATE.md)
- Original-Projekt: <https://github.com/bilawalsidhu/gods-eye-view>
- Daten: [STAC-Browser der Collection](https://data.geo.admin.ch/browser/index.html#/collections/ch.swisstopo.spezialbefliegungen)
