import { geoidShape } from './introGeoid.js';
import { createIntroGrid } from './introGrid.js';
import { createIntroImagery, toneShare, toneTo, wantedLevel } from './introImagery.js';
import { landAt } from './introLandMask.js';
import { createIntroReveal } from './introReveal.js';
import { STARTUP_CAMERA } from './startupDefaults.js';

/**
 * @file Intro der Ladeanzeige (Tell’s Auge, Vorgabe von Lukas 2026-12-27), ganz
 * in einem Raster aus gleich grossen ASCII-Zeichen (app/introGrid.js):
 *
 * 1. Das Tell-Bild steht `artMs` seit dem ersten Bild (nie länger als 4 s; das
 *    <pre> aus index.html).
 * 2. Wie aus einem Blatt Papier wird daraus die Weltkugel, ohne Drehung: Es wellt
 *    sich, die Ecken klappen nach hinten, es knittert (`sheetBend`, `sheetLift`)
 *    und schliesst sich, bis die Ränder sich hinten treffen (`curlPoint`).
 * 3. Die Kugel, verformt wie das Geoid (app/introGeoid.js), dreht sich mit ihren Satelliten weiter, bis die Startansicht
 *    eingerichtet ist (`land`, app/startupChrome.js) und die Schweiz am Rand
 *    erscheint. Geladen wird während Kugel, Flug und ASCII-Ansicht.
 * 4. Aus dieser Drehung heraus, ohne Halt, geht der Flug zum Aletschgletscher und
 *    legt sich in die Schrägansicht (`flightPath`, `viewSpot`). Farben aus
 *    Luftbildern (app/introImagery.js), am Schluss aus der wirklichen Karte.
 * 5. Angekommen, verschwindet die Ladeanzeige sofort: Ribbon und Panes stehen
 *    richtig da, nur das Kartenfenster zeigt noch die Zeichen (eigener Canvas in
 *    der Karte, gleiches Raster). Sie flimmern leicht, bis die Karte geladen ist;
 *    dann nehmen sie deren Farben an.
 * 6. `reveal`: Die echte Karte kommt weich zwischen den Zeichen hervor, sie lösen
 *    sich darin auf (app/introReveal.js).
 *
 * Den Wechsel in die LV95-Karte danach macht app/introProjection.js. Bei
 * "Bewegung reduzieren" oder abgeschaltetem Intro steht nur das Tell-Bild; bei
 * einer neuen Fenstergrösse (F11 des Starters) läuft es angepasst weiter (`refit`).
 * @module app/loaderIntro
 */

/** Zeichen der Art für Schweife, Bahnen, Sterne und Atmosphäre (leicht → dicht). */
const FINE_CHARS = ['_', '-', '~', '!', '+', '*'];
const SATELLITE_CHARS = ['@', '#', '%', '$', '8', 'B', 'M', 'W', 'Q', '&', '0', 'O'];
const SATELLITE_COLORS = [[255, 196, 84], [255, 226, 150], [255, 150, 96], [200, 255, 170]];
const FALLBACK_COLOR = [206, 202, 190];
const ATMOSPHERE = [120, 190, 235];
/** Erdachse: um die Blickachse geneigt, Nordpol leicht zum Betrachter. */
const AXIS_TILT = (23.4 * Math.PI) / 180;
const VIEW_PITCH = (16 * Math.PI) / 180;
const LIGHT = normalize([-0.55, 0.5, 0.68]);
/** Drehung des Globus in Grad/s (nach Osten, wie die Erde). */
const SPIN_SPEED = 42;
/** Globusradius als Anteil der kürzeren Bildschirmseite. */
const GLOBE_SHARE = 0.36;
const SATELLITES = 11;
const ORBIT_POINTS = 150;
const TRAIL = 9;
const STARS = 170;
const EARTH_RADIUS_KM = 6371;
/** Halber Öffnungswinkel von Cesium (60° über die längere Seite der Karte). */
const HALF_FOV = Math.PI / 6;
/** Boden am Aletschgletscher (m), für den Abstand der Kamera der Startansicht. */
const GROUND_M = 2200;
/** So weit (Grad) vor der Mitte ist die Schweiz, wenn der Flug beginnt: am Rand sichtbar. */
const RISE = 78;
/** Zeichen decken nur einen Teil ihrer Zelle: Bildfarben aufhellen. */
const PICTURE_GAIN = 1.45;
/**
 * Dichterampe, mit der die Art gesetzt ist (scripts/build-tell-logo.py),
 * locker → dicht.
 */
const RAMP = " .'`^\",:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW8%B@$";

function normalize(v) {
  const length = Math.hypot(...v) || 1;
  return v.map((value) => value / length);
}

const TO_RAD = Math.PI / 180;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
/** Weicher Verlauf 0…1. */
const smooth = (x) => clamp01(x) ** 2 * (3 - 2 * clamp01(x));
const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

/** Weich beschleunigen und abbremsen (0…1 → 0…1). */
export function easeInOutCubic(x) {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}


/** Die Zeichen der Art (ohne Leerzeichen), je einmal. */
export function artCharset(lines) {
  const set = new Set();
  for (const line of lines) for (const char of line) if (char.trim()) set.add(char);
  return [...set];
}

/** Die Zeichen der Art nach Dichte geordnet (locker → dicht). */
export function densityRamp(charset) {
  const ramp = [...RAMP].filter((char) => char !== ' ' && charset.includes(char));
  return ramp.length >= 2 ? ramp : [...charset];
}

/**
 * Zeichen einer Globusstelle (ASCII-Schattierung): Land dicht, Meer locker,
 * Eis dazwischen, je heller beleuchtet desto dichter. `grain` (−0.5…0.5)
 * verschiebt um einige Stufen der Rampe.
 */
export function shadeChar(ramp, kind, level, grain = 0) {
  const surface = kind === 'ocean' ? 0.02 + 0.2 * level : kind === 'ice' ? 0.3 + 0.5 * level : 0.32 + 0.68 * level;
  return ramp[Math.round(clamp01(surface + 0.36 * grain) * (ramp.length - 1))];
}

/** Gleichmässiges Rauschen 0…1 je ganzer Zahl (wiederholbar). */
function hash01(i) {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Körnung je Zelle der Art (−0.5…0.5) für `shadeChar`: zur Hälfte die
 * Dichte des Zeichens der Art (Leerzeichen locker), zur Hälfte Rauschen.
 */
export function textureGrain(lines, rows, cols, ramp) {
  const rank = new Map(ramp.map((char, i) => [char, i / Math.max(1, ramp.length - 1)]));
  const grain = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r += 1)
    for (let c = 0; c < cols; c += 1) {
      const density = rank.get(lines[r]?.[c]) ?? 0;
      grain[r * cols + c] = Math.max(-0.5, Math.min(0.5, 0.5 * (density - 0.6) + 0.5 * (hash01(r * cols + c) - 0.5)));
    }
  return grain;
}

const textureRow = (latitude, rows) => Math.min(rows - 1, Math.max(0, Math.floor(((90 - latitude) / 180) * rows)));
const textureCol = (longitude, cols) => Math.min(cols - 1, Math.floor(((((longitude + 180) / 360) % 1) + 1) % 1 * cols));

/** Zelle der Art, die als Textur an einer Stelle des Globus liegt. */
export function textureCell(latitude, longitude, rows, cols) {
  return { row: textureRow(latitude, rows), col: textureCol(longitude, cols) };
}

/** Oberfläche an einer Stelle: Land, Meer oder (polnah) Eis. */
function surfaceKind(latitude, longitude) {
  const land = landAt(latitude, longitude);
  if (Math.abs(latitude) > 64) return land || Math.abs(latitude) > 78 ? 'ice' : 'ocean';
  return land ? 'land' : 'ocean';
}

/**
 * Eine Stelle der sichtbaren Globushälfte. `x`, `y` normiert auf den Radius
 * (y nach unten wie am Bildschirm), `spin` Drehung um die Erdachse (rad).
 * @returns {{kind: 'ocean'|'land'|'ice', level: number, latitude: number, longitude: number}|null}
 *   null ausserhalb der Scheibe; `level` Helligkeit 0…1.
 */
export function globeSample(x, y, spin) {
  const spot = globeSpot(x, y);
  if (!spot) return null;
  const longitude = spot.longitude + (spin * 180) / Math.PI;
  return { kind: surfaceKind(spot.latitude, longitude), level: spot.level, latitude: spot.latitude, longitude };
}

/**
 * Der feste Teil einer Globusstelle: Breite, Licht und Länge ohne Drehung
 * (die Drehung verschiebt nur die Länge). Null ausserhalb der Scheibe.
 * `pitch`: Breite in der Bildmitte, `tilt`: Neigung der Erdachse bzw. Azimut,
 * der im Bild nach oben zeigt (rad).
 * @returns {{latitude: number, longitude: number, level: number}|null}
 */
export function globeSpot(x, y, pitch = VIEW_PITCH, tilt = AXIS_TILT) {
  const d2 = x * x + y * y;
  if (d2 > 1) return null;
  // Blickraum: x rechts, y oben, z zum Betrachter.
  const vx = x;
  const vy = -y;
  const vz = Math.sqrt(1 - d2);
  const light = Math.max(0, vx * LIGHT[0] + vy * LIGHT[1] + vz * LIGHT[2]);
  // Zurück in Erdkoordinaten: Neigung um die Blickachse, dann die Kippung.
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const ax = vx * ct + vy * st;
  const ay = -vx * st + vy * ct;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const by = ay * cp + vz * sp;
  const bz = -ay * sp + vz * cp;
  return {
    latitude: (Math.asin(Math.max(-1, Math.min(1, by))) * 180) / Math.PI,
    longitude: (Math.atan2(ax, bz) * 180) / Math.PI,
    level: 0.22 + 0.78 * light,
  };
}

/**
 * Farbe einer Globusstelle: Farbton der Art an dieser Stelle (`base`), die
 * Helligkeit nach Oberfläche und Licht – Land hell, Meer dunkel und
 * bläulich, Eis fast weiss. Schreibt in `out` (je Bild tausendfach: ohne
 * neue Arrays).
 */
export function globeColor(art, kind, level, out = [0, 0, 0]) {
  // Sehr dunkle Stellen der Art (die Statue) erst zu einem neutralen Ton
  // anheben, sonst blieben sie auf dem Globus schwarz.
  const raw = 0.299 * art[0] + 0.587 * art[1] + 0.114 * art[2];
  const lift = raw < 60 ? (60 - raw) / 60 : 0;
  const r = art[0] + (120 - art[0]) * lift;
  const g = art[1] + (118 - art[1]) * lift;
  const b = art[2] + (110 - art[2]) * lift;
  const luminance = Math.max(25, 0.299 * r + 0.587 * g + 0.114 * b);
  const target = kind === 'ocean' ? 40 + 105 * level : kind === 'ice' ? 90 + 160 * level : 70 + 170 * level;
  const k = target / luminance;
  out[0] = Math.min(255, r * k);
  out[1] = Math.min(255, g * k);
  out[2] = Math.min(255, b * k);
  if (kind === 'ocean') {
    out[0] += (0.45 * target - out[0]) * 0.55;
    out[1] += (0.8 * target - out[1]) * 0.55;
    out[2] += (1.35 * target - out[2]) * 0.55;
  } else if (kind === 'ice') {
    out[0] += (target - out[0]) * 0.55;
    out[1] += (target - out[1]) * 0.55;
    out[2] += (Math.min(255, target * 1.08) - out[2]) * 0.55;
  }
  return out;
}

/**
 * Satelliten auf geneigten Kreisbahnen um den Globus (Radius `radius` px).
 * Bahnebene: um die x-Achse geneigt (`inclination`), dann um die Blickachse
 * gedreht (`node`); innen schneller als aussen (Kepler: ω ~ a^−1.5).
 */
export function createSatellites(count, radius, random = Math.random, chars = SATELLITE_CHARS) {
  return Array.from({ length: count }, (_, i) => {
    const a = radius * (1.2 + 0.62 * random());
    const inclination = ((15 + 65 * random()) * Math.PI) / 180;
    const node = random() * 2 * Math.PI;
    const direction = random() < 0.75 ? 1 : -1;
    const [cn, sn, ci, si] = [Math.cos(node), Math.sin(node), Math.cos(inclination), Math.sin(inclination)];
    return {
      a,
      e1: [cn, sn, 0],
      e2: [-sn * ci, cn * ci, si],
      phase: random() * 2 * Math.PI,
      speed: direction * 2.1 * (radius / a) ** 1.5,
      char: chars[i % chars.length],
      color: SATELLITE_COLORS[i % SATELLITE_COLORS.length],
      appearMs: 250 + i * 110,
    };
  });
}

/** Punkt einer Bahn zum Winkel `angle` im Blickraum (x rechts, y oben, z vorn). */
export function orbitPoint(satellite, angle) {
  const c = Math.cos(angle) * satellite.a;
  const s = Math.sin(angle) * satellite.a;
  return {
    x: c * satellite.e1[0] + s * satellite.e2[0],
    y: c * satellite.e1[1] + s * satellite.e2[1],
    z: c * satellite.e1[2] + s * satellite.e2[2],
  };
}

/** Liegt ein Bahnpunkt hinter dem Globus (verdeckt)? */
export const behindGlobe = (point, radius) => point.z < 0 && point.x * point.x + point.y * point.y < radius * radius;

/**
 * Die Tell-Fläche auf dem Weg zur Kugel. `u`, `v` (−0.5…0.5, v nach oben):
 * Stelle der Fläche; `s` 0 (flach, `width` × `height`) … 1 (Kugel mit Radius
 * `radius`). Die Fläche behält beim Biegen ihre Länge und schrumpft zugleich
 * auf den Umfang der Kugel; u wird zur Länge, v zur Breite. Zugleich kippt sie
 * in die Lage der Weltkugel. `lift` hebt die Stelle senkrecht zur Fläche ab
 * (Wellen und Falten des Papiers).
 * @returns {{x: number, y: number, z: number}} x rechts, y oben, z zum Betrachter
 */
export function curlPoint(u, v, s, { width, height, radius }, lift = 0) {
  const bend = Math.max(1e-4, s);
  const lon = 2 * Math.PI * bend * u;
  const lat = Math.PI * bend * v;
  const rx = (width + (2 * Math.PI * radius - width) * s) / (2 * Math.PI * bend);
  const ry = (height + (Math.PI * radius - height) * s) / (Math.PI * bend);
  const cosLat = Math.cos(lat);
  const ax = (rx * cosLat + lift * cosLat) * Math.sin(lon);
  const by = (ry + lift) * Math.sin(lat);
  const bz = rx * (cosLat * Math.cos(lon) - 1) + radius * s + lift * cosLat * Math.cos(lon);
  // Umkehrung von globeSpot: Kippung, dann Neigung um die Blickachse.
  const [cp, sp] = [Math.cos(VIEW_PITCH * s), Math.sin(VIEW_PITCH * s)];
  const [ct, st] = [Math.cos(AXIS_TILT * s), Math.sin(AXIS_TILT * s)];
  const ay = by * cp - bz * sp;
  return { x: ax * ct - ay * st, y: ax * st + ay * ct, z: by * sp + bz * cp };
}

/** Wie weit sich eine Stelle des Blatts schon gebogen hat: die Ecken zuerst, die Mitte zuletzt. */
export function sheetBend(u, v, s) {
  const edge = Math.min(1, Math.hypot(u, v) / Math.SQRT1_2);
  return easeInOutCubic((s - 0.1 - 0.22 * (1 - edge)) / 0.62);
}

/** Dreieckswelle −1…1: gerade Falten mit scharfen Kanten, wie in Papier. */
const crease = (x) => 1 - 4 * Math.abs(x - Math.floor(x) - 0.5);

/**
 * Wie weit das Papier an einer Stelle aus der Fläche steht (Anteil des
 * Kugelradius): zuerst laufen Wellen hindurch, dann knittert es, am Schluss ist
 * es glatt gezogen.
 */
export function sheetLift(u, v, s) {
  const wave = Math.sin(Math.PI * clamp01(s / 0.6)) * 0.42 * Math.sin(2 * Math.PI * (1.3 * u + 0.7 * v - 2.2 * s));
  const folds = Math.sin(Math.PI * clamp01((s - 0.2) / 0.76)) ** 2;
  return wave + folds * (0.13 * crease(2.6 * u + 1.7 * v) + 0.1 * crease(3.1 * v - 2.3 * u + 0.3) + 0.05 * crease(6.3 * u + 5.2 * v + 0.6));
}

/** Heller (+) oder dunkler (−) an einer Stelle des Geoids; Licht von Nordwesten. */
function geoidLight(latitude, longitude, shape) {
  const slope = shape - geoidShape(latitude + 4, longitude - 4);
  return Math.max(-0.75, Math.min(0.85, 3.2 * shape - 26 * slope));
}

/**
 * Was eine Kamera über der Weltkugel an einer Bildstelle sieht: der Schnitt des
 * Sehstrahls mit der Kugel. Mit `lean` 0 schaut sie senkrecht hinunter, sonst
 * schräg in die Richtung, die im Bild oben liegt (`tilt`, siehe `globeSpot`).
 * @param {number} x Zellen von der Bildmitte nach rechts
 * @param {number} y nach unten
 * @param {{distance: number, latitude: number, tilt: number, lean: number, focal: number}} view
 *   `distance` km bis zur Stelle in der Bildmitte, `focal` Brennweite in Zellen;
 *   `geoid` 0…1: wie stark die Kugel zum Geoid verformt ist (braucht `longitude`)
 * @param {{hit: boolean, latitude: number, longitude: number, level: number, range: number, miss: number}} out
 *   `longitude` gegenüber der Bildmitte, `range` km bis zur Stelle; ohne Treffer
 *   `miss`: wie weit der Strahl über dem Boden vorbeigeht (Anteil des Erdradius)
 */
export function viewSpot(x, y, view, out) {
  const { distance, latitude, tilt, lean, focal } = view;
  const [cl, sl] = [Math.cos(lean), Math.sin(lean)];
  // Raum der Bildmitte: x rechts, y Blickrichtung am Boden, z nach oben; Ursprung Erdmitte.
  const dx = x / focal;
  const up = -y / focal;
  const dy = sl + up * cl;
  const dz = -cl + up * sl;
  const oy = -distance * sl;
  const oz = distance * cl + EARTH_RADIUS_KM;
  const a = dx * dx + dy * dy + dz * dz;
  const b = oy * dy + oz * dz;
  const c = distance * distance + 2 * distance * EARTH_RADIUS_KM * cl;
  const [ct, st] = [Math.cos(tilt), Math.sin(tilt)];
  const [cp, sp] = [Math.cos(latitude * TO_RAD), Math.sin(latitude * TO_RAD)];
  const geoid = view.geoid ?? 0;
  // Der Sehstrahl trifft die Kugel mit dem Radius, den das Geoid dort hat: in
  // wenigen Schritten angenähert (seine Buckel sind flach und breit).
  let radius = 1;
  let shape = 0;
  let way = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let round = geoid > 0 ? 4 : 1; round > 0; round -= 1) {
    const root = b * b - a * (c + EARTH_RADIUS_KM * EARTH_RADIUS_KM * (1 - radius * radius));
    out.hit = root >= 0 && b < 0;
    // Daneben: die nächste Stelle des Strahls, dort kann das Geoid noch vorstehen.
    way = (-b - Math.sqrt(Math.max(0, root))) / a;
    nx = way * dx;
    ny = oy + way * dy;
    nz = oz + way * dz;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    out.miss = b < 0 ? length / EARTH_RADIUS_KM - radius : 1;
    nx /= length;
    ny /= length;
    nz /= length;
    const ax = nx * ct + ny * st;
    const ay = ny * ct - nx * st;
    out.latitude = Math.asin(Math.max(-1, Math.min(1, ay * cp + nz * sp))) / TO_RAD;
    out.longitude = Math.atan2(ax, nz * cp - ay * sp) / TO_RAD;
    if (!geoid) break;
    shape = geoidShape(out.latitude, out.longitude + (view.longitude ?? 0));
    radius = 1 + geoid * shape;
  }
  if (!out.hit) return out;
  out.level = 0.22 + 0.78 * Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  // Relief sichtbar machen: Beulen heller, Dellen dunkler, die Hänge im Licht.
  out.relief = geoid ? geoid * geoidLight(out.latitude, out.longitude + (view.longitude ?? 0), shape) : 0;
  out.level = clamp01(out.level * (1 + out.relief));
  out.range = way * Math.sqrt(a);
  return out;
}

/**
 * Der Flug von der drehenden Weltkugel in die Startansicht, in einem Zug: Die
 * Drehung läuft mit `speed` (Grad/s, nach Westen negativ) weiter und wird erst
 * über dem Ziel null. Der seitliche Abstand zum Ziel schrumpft mit der
 * Entfernung, darum bleibt das Ziel immer im Bild.
 * @param {object} from Ansicht am Anfang (`viewSpot`, dazu `longitude`, `x`, `y` der Bildmitte)
 * @param {object} to Ansicht am Ende
 * @param {number} speed
 * @param {number} longest Dauer in s; kürzer, wenn die Drehung sonst zurückliefe
 * @returns {{seconds: number, at: (second: number) => object}}
 */
export function flightPath(from, to, speed, longest) {
  const sign = Math.sign(speed) || 1;
  const way = (((to.longitude - from.longitude) * sign) % 360 + 360) % 360;
  const seconds = Math.min(longest, (2.9 * way) / Math.max(1e-6, Math.abs(speed)));
  const pace = way > 0 ? (Math.abs(speed) * seconds) / way : 0;
  return {
    seconds,
    at(second) {
      const t = clamp01(second / seconds);
      const ratio = (to.distance / from.distance) ** easeInOutCubic(t);
      const near = ratio ** 0.9;
      const left = (1 - t * t * (3 - 2 * t) - pace * t * (1 - t) * (1 - t)) * near;
      const turn = easeInOutCubic((t - 0.2) / 0.8);
      const along = easeInOutCubic(t);
      const between = (key, e) => from[key] + (to[key] - from[key]) * e;
      return {
        distance: from.distance * ratio,
        latitude: to.latitude + (from.latitude - to.latitude) * (1 - along) * near,
        longitude: to.longitude - sign * way * left,
        tilt: between('tilt', turn),
        lean: between('lean', easeInOutCubic((t - 0.35) / 0.65)),
        focal: between('focal', along),
        // Beim Näherkommen wird aus dem überhöhten Geoid die wirkliche Erde.
        geoid: (from.geoid ?? 0) * (1 - easeInOutCubic(t / 0.45)),
        x: between('x', along),
        y: between('y', along),
      };
    },
  };
}

/**
 * Die Karte für die Zeichen aufbereiten: Die Helligkeiten auf den ganzen Bereich
 * strecken (5 % dunkelste … 5 % hellste Stellen), sonst wäre der helle Gletscher
 * eine einzige weisse Fläche. Ändert `data` (RGBA) und gibt es zurück.
 */
export function stretchTones(data) {
  const histogram = new Uint32Array(256);
  let count = 0;
  const lightOf = (at) => 0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2];
  for (let at = 0; at < data.length; at += 4) {
    if (!data[at + 3]) continue;
    histogram[Math.min(255, Math.floor(lightOf(at)))] += 1;
    count += 1;
  }
  const level = (share) => {
    let sum = 0;
    for (let i = 0; i < 256; i += 1) if ((sum += histogram[i]) >= share * count) return i;
    return 255;
  };
  const [low, high] = [level(0.05), level(0.95)];
  if (!count || high - low < 8) return data;
  for (let at = 0; at < data.length; at += 4) {
    const light = Math.max(1, lightOf(at));
    const gain = (38 + 217 * clamp01((light - low) / (high - low)) ** 1.25) / light;
    for (let k = 0; k < 3; k += 1) data[at + k] = Math.min(255, data[at + k] * gain);
  }
  return data;
}

/** Ausdehnung der nicht leeren Pixel (RGBA), null wenn alles leer ist. */
export function filledBox(data, cols, rows) {
  const box = { x0: cols, y0: rows, x1: -1, y1: -1 };
  for (let y = 0; y < rows; y += 1)
    for (let x = 0; x < cols; x += 1) {
      if (!data[(y * cols + x) * 4 + 3]) continue;
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y);
      box.y1 = Math.max(box.y1, y);
    }
  return box.x1 < 0 ? null : box;
}

/** Punkt in der Bildmitte der Startansicht (Erde als Ebene genügt auf 20 km). */
export function lookTarget(camera = STARTUP_CAMERA, groundM = GROUND_M) {
  const distanceKm = (camera.alt - groundM) / 1000 / Math.tan((-camera.pitch * Math.PI) / 180);
  const heading = (camera.heading * Math.PI) / 180;
  const degrees = (distanceKm / EARTH_RADIUS_KM) * (180 / Math.PI);
  return { lat: camera.lat + degrees * Math.cos(heading), lon: camera.lon + (degrees * Math.sin(heading)) / Math.cos((camera.lat * Math.PI) / 180) };
}

let current = null;

/**
 * Das laufende Intro für app/startupChrome.js; ohne Intro tun beide nichts.
 * @returns {{enabled: boolean, land: Function, reveal: Function}}
 */
export function loaderIntro() {
  return current ?? { enabled: false, land: async () => false, reveal: async () => {} };
}

/** Farbe je Zelle aus dem Bild mit einem Pixel je Zeichen; null ohne Bild. */
async function loadCellColors(url, cols, rows) {
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, cols, rows);
    return ctx.getImageData(0, 0, cols, rows).data;
  } catch {
    return null;
  }
}

/**
 * Das Intro abspielen.
 * @param {HTMLElement|null} loadingScreen #loading-screen
 * @param {{artMs?: number, morphMs?: number, orbitMs?: number, flightMs?: number, revealMs?: number, enabled?: boolean}} [options]
 *   `orbitMs`: so lange dreht sich der Globus mindestens. `enabled: false` (Einstellungen ▸
 *   Allgemein): kein Intro, das Tell-Bild bleibt stehen.
 * @returns {{enabled: boolean, land: Function, reveal: Function, stop: () => void}}
 *   `land({sample, host, loaded})` führt den Globus zur Startansicht und ist fertig,
 *   wenn sie als ASCII-Bild steht; `sample(cols, rows, box)` liefert die Karte
 *   mit einem Pixel je Zelle, `host` nimmt den Canvas über der Karte auf.
 *   `reveal()` blendet die Zeichen in die echte Karte über.
 */
export function playLoaderIntro(
  loadingScreen,
  { artMs = 3500, morphMs = 2000, orbitMs = 1200, flightMs = 4200, revealMs = 2200, enabled = true } = {},
) {
  current = null;
  const pre = loadingScreen?.querySelector?.('.loader-stage .loader-ascii');
  const none = { enabled: false, land: async () => false, reveal: async () => {}, stop() {} };
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!enabled || !pre || reduced || typeof requestAnimationFrame !== 'function') return none;
  const lines = pre.textContent.split('\n');
  const rows = lines.length;
  const cols = Math.max(...lines.map((line) => line.length));
  const charset = artCharset(lines);
  if (!rows || !cols || !charset.length) return none;
  // Alles, was an der Fenstergrösse hängt: `measure()` setzt es, auch nach einem Wechsel
  // während des Intros (der Starter main/main.py schaltet gleich nach dem Öffnen auf F11).
  let cell = 0;
  let width = 0;
  let height = 0;
  let box = null;
  let layout = null;
  let grid = null;
  let c0 = 0;
  let c1 = 0;
  let r0 = 0;
  let r1 = 0;
  /** Bildmitte und Globus in Zellen, damit Kreise rund bleiben. */
  let cx = 0;
  let cy = 0;
  let globe = 0;
  let satellites = [];
  let stars = [];
  let artCells = [];
  let focal = 0;
  let eye = 0;
  let space = null;

  const imagery = createIntroImagery(lookTarget());
  let artColors = null;
  void loadCellColors('/tell-ascii-colors.png', cols, rows).then((data) => {
    artColors = data;
  });
  const fallback = [...FALLBACK_COLOR];
  const artColor = (index, out) => {
    for (let k = 0; k < 3; k += 1) out[k] = artColors ? artColors[index * 4 + k] : fallback[k];
    return out;
  };
  const ramp = densityRamp(charset);
  const rampCodes = Uint16Array.from(ramp, (char) => char.charCodeAt(0));
  const grain = textureGrain(lines, rows, cols, ramp);
  const pickChars = (wanted) => {
    const present = wanted.filter((char) => charset.includes(char));
    return present.length ? present : charset.slice(0, 4);
  };
  const fine = pickChars(FINE_CHARS).map((char) => char.charCodeAt(0));
  const depth = new Float32Array(cols * rows);
  const target = lookTarget();
  const upAzimuth = ((((STARTUP_CAMERA.heading + 180) % 360) + 360) % 360 - 180) * TO_RAD;

  /** Raster und Lage für die jetzige Fenstergrösse; false, wenn das nicht geht. */
  function measure() {
    // Zellen 1 em × 1 em (Glyphe 0.6 em + 0.4 em Abstand, Zeilenhöhe 1, siehe controls.css).
    const size = parseFloat(getComputedStyle(pre).fontSize);
    const rect = pre.getBoundingClientRect();
    if (!(size > 0) || !(rect.width > 0) || !innerWidth || !innerHeight) return false;
    const nextLayout = { cols, rows, cell: size, left: rect.left, top: rect.top, width: innerWidth, height: innerHeight };
    const next = createIntroGrid({ ...nextLayout, className: 'loader-intro' });
    if (!next) return false;
    if (grid?.canvas.isConnected) grid.canvas.replaceWith(next.canvas);
    [grid, layout, box, cell, width, height] = [next, nextLayout, rect, size, innerWidth, innerHeight];
    ({ c0, c1, r0, r1 } = grid.visible);
    cx = (width / 2 - box.left) / cell - 0.5;
    cy = (height / 2 - box.top) / cell - 0.5;
    const before = globe;
    globe = (Math.min(width, height) * GLOBE_SHARE) / cell;
    // Dieselben Satelliten bleiben auf ihren Bahnen, nur im neuen Massstab.
    if (satellites.length) for (const satellite of satellites) satellite.a *= globe / before;
    else satellites = createSatellites(SATELLITES, globe, Math.random, pickChars(SATELLITE_CHARS));
    stars = Array.from({ length: STARS }, () => ({
      index: (r0 + Math.floor(Math.random() * (r1 - r0))) * cols + c0 + Math.floor(Math.random() * (c1 - c0)),
      code: fine[Math.floor(Math.random() * Math.min(4, fine.length))],
      phase: Math.random() * 2 * Math.PI,
      speed: 0.6 + Math.random() * 2.2,
      level: 0.18 + Math.random() * 0.4,
    }));
    artCells = [];
    for (let r = r0; r < r1; r += 1) for (let c = c0; c < c1; c += 1) if ((lines[r]?.[c] ?? ' ') !== ' ') artCells.push(r * cols + c);
    // Die Weltkugel so weit weg, dass sie im Bild den Radius `globe` hat.
    focal = Math.max(width, height) / 2 / Math.tan(HALF_FOV) / cell;
    eye = globe / Math.sin(Math.atan(globe / focal));
    space = { distance: EARTH_RADIUS_KM * (eye / globe - 1), latitude: VIEW_PITCH / TO_RAD, longitude: 0, tilt: AXIS_TILT, lean: 0, focal, x: cx, y: cy, geoid: 1 };
    return true;
  }
  /** Die Startansicht: gleiche Kamera, Bildmitte in der Mitte des Kartenfensters. */
  function startView() {
    const map = landing?.host?.getBoundingClientRect?.();
    const known = map?.width > 0 && map?.height > 0;
    return {
      distance: (STARTUP_CAMERA.alt - GROUND_M) / 1000 / Math.sin(-STARTUP_CAMERA.pitch * TO_RAD),
      latitude: target.lat,
      longitude: target.lon,
      tilt: upAzimuth,
      lean: (90 + STARTUP_CAMERA.pitch) * TO_RAD,
      focal: known ? Math.max(map.width, map.height) / 2 / Math.tan(HALF_FOV) / cell : focal,
      x: known ? (map.left + map.width / 2 - box.left) / cell - 0.5 : cx,
      y: known ? (map.top + map.height / 2 - box.top) / cell - 0.5 : cy,
    };
  }

  const a = [0, 0, 0];
  const b = [0, 0, 0, 0];
  const put = (index, code, color, alpha = 1) => grid.set(index, code, color[0], color[1], color[2], alpha);
  const cellAt = (x, y) => {
    const c = Math.round(cx + x);
    const r = Math.round(cy - y);
    return c < c0 || c >= c1 || r < r0 || r >= r1 ? -1 : r * cols + c;
  };
  /** Zeichen nach Helligkeit eines Bildpunkts, mit etwas Körnung. */
  const pictureCode = (color, index) => {
    const light = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255;
    return rampCodes[Math.round(clamp01(0.12 + 0.95 * light + 0.12 * grain[index]) * (rampCodes.length - 1))];
  };
  const brighten = (color) => {
    for (let k = 0; k < 3; k += 1) color[k] = Math.min(255, color[k] * PICTURE_GAIN + 8);
    return color;
  };

  function drawStars(seconds, alpha) {
    if (alpha <= 0) return;
    for (const star of stars) grid.set(star.index, star.code, 190, 215, 255, alpha * star.level * (0.55 + 0.45 * Math.sin(seconds * star.speed + star.phase)));
  }

  const spot = { relief: 0, hit: false, latitude: 0, longitude: 0, level: 0, range: 0, miss: 0 };
  /**
   * Der Globus (oder im Flug sein Ausschnitt): je Zelle Ort, Zeichen, Farbe.
   * `picture` 0…1: von der gezeichneten Erde zum Luftbild.
   */
  function drawGlobe(view, picture = 0, share = 1) {
    // Von weit weg nur die Umgebung der Kugel, im Flug das ganze Bild.
    const reach = view.distance > EARTH_RADIUS_KM && !view.lean ? ((1.1 + 0.17 * (view.geoid ?? 0)) * view.focal * EARTH_RADIUS_KM) / Math.sqrt(view.distance * (view.distance + 2 * EARTH_RADIUS_KM)) + 2 : Infinity;
    for (let r = Math.max(r0, Math.floor(view.y - reach)); r < Math.min(r1, view.y + reach); r += 1)
      for (let c = Math.max(c0, Math.floor(view.x - reach)); c < Math.min(c1, view.x + reach); c += 1) {
        const index = r * cols + c;
        if (share < 1 && hash01(index) > share) continue;
        viewSpot(c - view.x, r - view.y, view, spot);
        if (!spot.hit) {
          // Atmosphäre: ein feiner Saum, aussen schwächer.
          const edge = 1 - spot.miss / 0.08;
          if (edge > 0) put(index, fine[1 + (index & 1)] ?? fine[0], ATMOSPHERE, edge * 0.55);
          continue;
        }
        const lon = spot.longitude + view.longitude;
        const degrees = spot.range / view.focal / EARTH_RADIUS_KM / TO_RAD;
        const cover = picture > 0 ? picture * imagery.sample(spot.latitude, lon, wantedLevel(degrees), b) : 0;
        let code = 0;
        // Die gezeichnete Erde nur, solange noch etwas von ihr zu sehen ist.
        if (cover < 0.99) {
          const kind = surfaceKind(spot.latitude, lon);
          const cellIndex = textureRow(spot.latitude, rows) * cols + textureCol(lon, cols);
          globeColor(artColor(cellIndex, a), kind, spot.level, a);
          if (spot.relief) for (let k = 0; k < 3; k += 1) a[k] = Math.min(255, a[k] * (1 + 0.8 * spot.relief) + Math.max(0, spot.relief) * 26);
          code = shadeChar(ramp, kind, spot.level, grain[cellIndex]).charCodeAt(0);
        }
        if (cover > 0) {
          // Farben wie der drehende Geoid, näher dann die von SWISSIMAGE.
          toneTo(brighten(b), toneShare(b[3], degrees));
          // Das Licht der Kugel verschwindet, je näher man kommt.
          const light = Math.max(spot.level, picture);
          const share = cover < 0.99 ? cover : 1;
          for (let k = 0; k < 3; k += 1) a[k] += (b[k] * light - a[k]) * share;
          if (!code || hash01(index + 7) < cover) code = pictureCode(a, index);
        }
        put(index, code, a);
      }
  }

  /**
   * Die wirkliche Karte (ein Pixel je Zelle) über den Flug legen: `scale` 2 → 1
   * beim Näherkommen, sie wächst also mit und wird dabei deckend. Solange sie
   * kleiner ist als ihr Fenster (`soft`), läuft sie gegen den Rand weich aus.
   */
  function drawMap(view, scale, share, soft = false) {
    if (!picture || share <= 0) return;
    const { x0, y0, x1, y1 } = pictureBox;
    const margin = (Math.min(x1 - x0, y1 - y0) / 2) * Math.min(0.8, Math.max(0.15, 5 * (scale - 1)));
    for (let r = r0; r < r1; r += 1)
      for (let c = c0; c < c1; c += 1) {
        const sc = Math.round(view.x + (c - view.x) * scale);
        const sr = Math.round(view.y + (r - view.y) * scale);
        if (sc < x0 || sr < y0 || sc > x1 || sr > y1) continue;
        const from = (sr * cols + sc) * 4;
        if (!picture[from + 3]) continue;
        const part = soft ? share * smooth(Math.min(sc - x0, x1 - sc, sr - y0, y1 - sr) / margin) : share;
        const index = r * cols + c;
        for (let k = 0; k < 3; k += 1) b[k] = picture[from + k];
        for (let k = 0; k < 3; k += 1) a[k] = grid.colors[index * 4 + k] + (b[k] - grid.colors[index * 4 + k]) * part;
        put(index, hash01(index + 7) < part ? pictureCode(b, index) : grid.codes[index], a);
      }
  }

  /** `scale`: Grösse der Bahnen gegenüber der Kugel mit Radius `globe`. */
  function drawOrbits(seconds, front, alpha, scale = 1) {
    if (alpha <= 0) return;
    for (const satellite of satellites) {
      const at = (angle) => {
        const point = orbitPoint(satellite, angle);
        return { x: point.x * scale, y: point.y * scale, z: point.z * scale };
      };
      for (let i = 0; i < ORBIT_POINTS; i += 1) {
        const point = at((i / ORBIT_POINTS) * 2 * Math.PI);
        // Vor dem Globus keine Bahnlinie: Ein schwaches Zeichen stünde dort wie ein Loch.
        if (point.z >= 0 !== front || Math.hypot(point.x, point.y) < globe * Math.max(1, scale)) continue;
        const index = cellAt(point.x, point.y);
        if (index >= 0) grid.set(index, fine[0], 120, 200, 255, alpha * (front ? 0.32 : 0.15));
      }
      const angle = satellite.phase + satellite.speed * seconds;
      for (let k = TRAIL; k >= 0; k -= 1) {
        const point = at(angle - Math.sign(satellite.speed) * k * 0.065);
        if (point.z >= 0 !== front || behindGlobe(point, globe * Math.max(1, scale))) continue;
        const index = cellAt(point.x, point.y);
        if (index < 0) continue;
        const code = k ? fine[Math.max(0, fine.length - 1 - Math.floor((k / (TRAIL + 1)) * fine.length))] : satellite.char.charCodeAt(0);
        put(index, code, k ? mix(satellite.color, [120, 200, 255], 0.5) : satellite.color, alpha * (0.65 + (0.35 * point.z) / (satellite.a * scale)) * (k ? (1 - k / (TRAIL + 1)) * 0.65 : 1));
      }
    }
  }

  /**
   * Aus dem Tell-Bild wird wie aus einem Blatt Papier eine Kugel, `s` 0…1: Es
   * hebt ab, wellt sich, die Ecken klappen nach hinten, es knittert, zieht sich
   * glatt und schnappt zur Kugel zusammen. Es dreht sich dabei nicht (Vorgabe von
   * Lukas); erst die fertige Kugel kommt in Drehung.
   */
  function drawMorph(s, seconds) {
    if (s > 0) grid.fade(0.6);
    else grid.clear();
    drawStars(seconds, s);
    depth.fill(-Infinity);
    const lens = easeInOutCubic(s / 0.3);
    const settled = clamp01((s - 0.86) / 0.14);
    const shape = { width: cols, height: rows, radius: globe };
    // Das Blatt kommt zuerst näher und nickt nach vorn, die Kugel federt zuletzt.
    const near = 0.3 * eye * Math.sin(Math.PI * clamp01(s / 0.7)) ** 2;
    const nod = 0.5 * Math.sin(2 * Math.PI * clamp01(s / 0.85)) * (1 - s);
    const [cn, sn] = [Math.cos(nod), Math.sin(nod)];
    // Kurz vor dem Schluss fest zusammengedrückt.
    const squeeze = 1 - 0.14 * Math.sin(Math.PI * clamp01((s - 0.62) / 0.38)) ** 2;
    const relief = clamp01(s / 0.15) * (1 - settled);
    // Von der Mitte des Rasters zur Mitte des Bildschirms.
    const ox = (cols - 1) / 2 - cx;
    const oy = (rows - 1) / 2 - cy;
    const centred = 1 - easeInOutCubic(s / 0.8);
    for (const index of artCells) {
      const r = Math.floor(index / cols);
      const c = index - r * cols;
      const u = (c + 0.5) / cols - 0.5;
      const v = 0.5 - (r + 0.5) / rows;
      const bend = sheetBend(u, v, s);
      const lift = sheetLift(u, v, s);
      // Es wird gleich das Geoid daraus, keine runde Kugel.
      const swelling = bend * geoidShape(v * 180, u * 360);
      const point = curlPoint(u, v, bend, shape, (lift + swelling) * globe);
      const y = (point.y * cn - point.z * sn) * squeeze;
      const z = (point.y * sn + point.z * cn) * squeeze + near;
      if (z > 0.8 * eye) continue;
      const scale = 1 + (focal / (eye - z) - 1) * lens;
      const to = cellAt(point.x * squeeze * scale + ox * centred, y * scale - oy * centred);
      if (to < 0 || z <= depth[to]) continue;
      depth[to] = z;
      artColor(index, a);
      let code = lines[r].charCodeAt(c);
      if (s > 0) {
        const [latitude, longitude] = [v * 180, u * 360];
        const kind = surfaceKind(latitude, longitude);
        const level = 0.35 + 0.65 * clamp01(point.z / globe);
        globeColor(a, kind, level, b);
        const earth = clamp01((bend - 0.35) / 0.65);
        for (let k = 0; k < 3; k += 1) a[k] += (b[k] - a[k]) * earth;
        // Licht von links oben: Jede Falte hat eine helle und eine dunkle Seite.
        const slope = (sheetLift(u - 0.012, v + 0.012, s) - lift) * 7;
        const light = 1 - relief * Math.max(-0.75, Math.min(0.6, slope));
        for (let k = 0; k < 3; k += 1) a[k] = Math.min(255, a[k] * light + Math.max(0, light - 1) * 45);
        if (hash01(index) < earth) code = shadeChar(ramp, kind, clamp01(level * light), grain[index]).charCodeAt(0);
      }
      put(to, code, a);
    }
    if (settled > 0) drawGlobe(space, 0, settled);
    return 0;
  }

  let stopped = false;
  let frame = 0;
  let overlay = null;
  let phase = 'art';
  let phaseSeconds = 0;
  let clock = 0;
  let longitude = 0;
  let speed = 0;
  let flight = null;
  /** Länge und Drehung beim Beginn des Flugs, um ihn neu zu rechnen. */
  let departure = null;
  let resized = false;
  /** Die unveränderten Farben der Karte je Zelle, für `reveal`. */
  let truth = null;
  let sampled = null;
  let reveal = null;
  let picture = null;
  /** Ausdehnung der Karte im Bild (Zellen) und wie weit sie schon eingeblendet ist. */
  let pictureBox = null;
  let pictureShown = 0;
  let landing = null;
  let resolveLanding = null;
  let resolveReveal = null;
  let blended = 0;
  let shimmer = 0;
  let landed = false;
  const enter = (next) => {
    phase = next;
    phaseSeconds = 0;
  };

  function finish() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    imagery.stop();
    landing?.pace?.(null);
    globalThis.removeEventListener('resize', onResize);
    grid.canvas.remove();
    overlay?.canvas.remove();
    loadingScreen.classList.remove('is-intro', 'is-zoom', 'is-landed');
    resolveLanding?.(landed);
    resolveReveal?.();
  }

  /** Die Startansicht lesen, ein Pixel je Zelle. */
  function readStartView() {
    const own = layout;
    const reading = Promise.resolve(landing.sample?.(cols, rows, { ...layout })).catch(() => null);
    return reading.then((image) => {
      // Das Fenster hat inzwischen eine andere Grösse: Die nächste Lesung zählt.
      if (own !== layout) return;
      pictureBox = image ? filledBox(image, cols, rows) : null;
      truth = pictureBox ? image.slice() : null;
      picture = pictureBox ? stretchTones(image) : null;
      // Gelesen: Bis zur Ankunft braucht es den verdeckten Globus kaum mehr.
      if (picture && !landed) landing.pace?.(4);
    });
  }

  /** Den Flug ab `departure` rechnen und die Karte lesen, sobald sie geladen ist. */
  function planFlight() {
    picture = null;
    pictureShown = 0;
    sampled = Promise.resolve(landing.loaded).then(() => (stopped ? null : readStartView()));
    flight = flightPath({ ...space, longitude: departure.longitude }, startView(), departure.speed, flightMs / 1000);
  }

  /** Das Bild des Flugs in die Karte legen, unter Ribbon und Panes. */
  function coverMap() {
    overlay?.canvas.remove();
    const host = landing.host;
    overlay = host ? createIntroGrid({ ...layout, className: 'ascii-view', opaque: true }) : null;
    if (!overlay) return;
    overlay.codes.set(grid.codes);
    overlay.colors.set(grid.colors);
    // Auch leere Zellen decken die Karte noch zu.
    for (let i = 3; i < overlay.colors.length; i += 4) overlay.colors[i] = 255;
    overlay.draw();
    host.append(overlay.canvas);
  }

  function onResize() {
    resized = true;
  }

  /** Neue Fenstergrösse (F11): am selben Punkt des Intros weitermachen. */
  function refit() {
    resized = false;
    if (innerWidth === width && innerHeight === height) return;
    // Die letzte Überblendung ist kurz und hängt an den Bildpunkten: dann gleich die Karte.
    if (phase === 'reveal' || !measure()) {
      finish();
      return;
    }
    if (!flight) return;
    planFlight();
    if (phase !== 'waiting') return;
    blended = 0;
    grid.clear();
    drawGlobe(flight.at(flight.seconds), 1);
    coverMap();
  }

  const steps = {
    art() {
      // Ab dem ersten Bild gezählt, nicht erst ab dem Start dieses Skripts.
      const shown = performance.getEntriesByName?.('first-contentful-paint')[0]?.startTime ?? 0;
      if (performance.now() - shown < artMs) return;
      loadingScreen.append(grid.canvas);
      drawMorph(0, 0);
      grid.draw();
      loadingScreen.classList.add('is-intro');
      enter('morph');
    },
    morph() {
      const s = clamp01((phaseSeconds * 1000) / morphMs);
      longitude = drawMorph(s, clock);
      grid.draw();
      if (s >= 1) enter('orbit');
    },
    orbit() {
      const begin = easeInOutCubic(phaseSeconds / 0.7);
      // Grad, bis die Schweiz am Rand erscheint (die Länge der Bildmitte nimmt ab).
      const ahead = (((longitude - target.lon - RISE) % 360) + 360) % 360;
      const ready = landing && phaseSeconds * 1000 >= orbitMs;
      // Ist alles geladen, dreht sie bis dahin schneller.
      const wanted = ready ? -Math.min(130, SPIN_SPEED + 0.9 * ahead) : -SPIN_SPEED;
      speed += (wanted - speed) * Math.min(1, step * 4);
      const next = longitude + speed * step;
      // Die eben geformte Kugel federt nach, die Satelliten schiessen heraus.
      const bounce = 1 + 0.16 * Math.exp(-4.5 * phaseSeconds) * Math.sin(10 * phaseSeconds);
      grid.clear();
      drawStars(clock, 1);
      drawOrbits(clock, false, begin, 0.4 + 0.6 * begin);
      drawGlobe({ ...space, longitude: next, distance: space.distance / bounce });
      drawOrbits(clock, true, begin, 0.4 + 0.6 * begin);
      grid.draw();
      if (ready && ahead <= -speed * step) {
        departure = { longitude: next, speed };
        planFlight();
        loadingScreen.classList.add('is-zoom');
        enter('flight');
      }
      longitude = next;
    },
    flight() {
      const t = clamp01(phaseSeconds / flight.seconds);
      const view = flight.at(phaseSeconds);
      const away = 1 - clamp01(t / 0.3);
      const scale = space.distance / view.distance;
      grid.clear();
      drawStars(clock, away);
      drawOrbits(clock, false, away, scale);
      drawGlobe(view, smooth((t - 0.1) / 0.32));
      drawOrbits(clock, true, away, scale);
      if (picture) pictureShown = Math.min(1, pictureShown + step / 0.8);
      const zoom = view.distance / flight.at(flight.seconds).distance;
      drawMap(view, zoom, smooth(2 - zoom) * pictureShown, true);
      grid.draw();
      if (t < 1) return;
      enter('arrive');
    },
    arrive() {
      const view = flight.at(flight.seconds);
      // Ist die Karte noch nicht geladen, vorerst das Luftbild.
      blended = picture ? pictureShown : 0;
      drawMap(view, 1, blended);
      grid.draw();
      // Dasselbe Bild in die Karte legen: Die Ladeanzeige kann verschwinden.
      coverMap();
      loadingScreen.classList.add('is-landed');
      landed = Boolean(overlay);
      landing.pace?.(null);
      enter('waiting');
      resolveLanding?.(landed);
      resolveLanding = null;
    },
    waiting() {
      if (!overlay) return;
      if (picture && blended < 1) {
        blended = Math.min(1, blended + step / 0.6);
        const view = flight.at(flight.seconds);
        grid.clear();
        drawGlobe(view, 1);
        drawMap(view, 1, blended);
        overlay.codes.set(grid.codes);
        overlay.colors.set(grid.colors);
        for (let i = 3; i < overlay.colors.length; i += 4) overlay.colors[i] = 255;
        overlay.draw();
        return;
      }
      // Leichtes Flimmern: einige Zeichen wechseln, die Farben bleiben.
      if (picture || (shimmer += step) < 0.12) return;
      shimmer = 0;
      for (let i = 0; i < (cols * rows) / 60; i += 1) {
        const index = Math.floor(Math.random() * cols * rows);
        const level = rampCodes.indexOf(grid.codes[index]);
        if (level >= 0) overlay.codes[index] = rampCodes[Math.min(rampCodes.length - 1, Math.max(0, level + Math.round(Math.random() * 12 - 6)))];
      }
      overlay.draw();
    },
    reveal() {
      const t = clamp01((phaseSeconds * 1000) / revealMs);
      reveal.draw(t);
      if (t >= 1) finish();
    },
  };

  if (!measure()) return none;
  let last = performance.now();
  let step = 0;
  function tick(now) {
    if (stopped) return;
    // Während die Karte lädt, stockt der Browser: höchstens 0.1 s je Bild weiter.
    step = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    clock += step;
    phaseSeconds += step;
    try {
      if (resized) refit();
      if (stopped) return;
      imagery.frame(now);
      steps[phase]();
    } catch (error) {
      console.warn('[Intro] stopped:', error);
      finish();
      return;
    }
    if (!stopped) frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
  globalThis.addEventListener('resize', onResize);

  current = {
    enabled: true,
    land(options = {}) {
      if (stopped) return Promise.resolve(false);
      landing = options;
      // Der Globus lädt verdeckt: seltener zeichnen, damit der Flug flüssig bleibt.
      landing.pace?.(20);
      return new Promise((resolve) => {
        resolveLanding = resolve;
      });
    },
    async reveal() {
      // Die Karte lesen, dann die Zeichen in ihre Farben überblenden.
      for (let reading = null; reading !== sampled; ) {
        reading = sampled;
        await reading;
      }
      while (!stopped && overlay && picture && blended < 1) await new Promise((resolve) => setTimeout(resolve, 30));
      if (stopped) return undefined;
      const { x, y } = startView();
      const map = landing?.host?.getBoundingClientRect?.();
      const centre = { x, y, halfWidth: (map?.width || width) / 2 / cell + 1, halfHeight: (map?.height || height) / 2 / cell + 1 };
      reveal = overlay ? createIntroReveal({ grid: overlay, truth, centre }) : null;
      if (!reveal) {
        finish();
        return undefined;
      }
      // Die Ladeanzeige ist weg: Ihr Canvas wird nicht mehr gebraucht.
      grid.canvas.remove();
      return new Promise((resolve) => {
        resolveReveal = resolve;
        enter('reveal');
      });
    },
    stop: finish,
  };
  return current;
}
