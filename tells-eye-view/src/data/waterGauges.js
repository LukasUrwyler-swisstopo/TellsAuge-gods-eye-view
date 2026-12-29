import { STAC_COLLECTION_URL, RADAR_GRID, readOdimRainRate, rzcAssets, stacItemId } from '../layers/meteoswissRadar/model.js';
import { wgs84ToLv95 } from './lv95.js';

/**
 * @file Aktuelle Messwerte von Wasser und Regen (Schweiz), direkt aus dem
 * Browser und ohne Schlüssel, für die Simulationen:
 *
 * - Abfluss der BAFU-Messstationen: Linked Data des Bundes (LINDAS),
 *   https://environment.ld.admin.ch/foen/hydro, alle 10 Minuten.
 * - Regen an den Stationen von MeteoSchweiz (SwissMetNet und
 *   Niederschlagsmessnetz): 10-Minuten-Summen, Open Government Data.
 * - Regen im Gebiet: Niederschlagsradar von MeteoSchweiz (1 km, 5 Minuten).
 *
 * Alle Werte sind ungeprüfte Rohdaten.
 * @module data/waterGauges
 */

const LINDAS = 'https://environment.ld.admin.ch/query';
const HYDRO = 'https://environment.ld.admin.ch/foen/hydro';
const METEO = 'https://data.geo.admin.ch/ch.meteoschweiz';
const FRESH_MS = 5 * 60_000;
/** Ältere Messwerte zählen nicht als aktuell. */
export const MAX_AGE_MS = 3 * 3_600_000;
const TIMEOUT_MS = 20_000;

/**
 * Stationen, deren Abfluss LINDAS in l/s statt m³/s führt. Der Datensatz nennt
 * die Einheit nicht (`isLiter` ist überall wahr); abgeglichen am 29.12.2026
 * mit api.existenz.ch, das sie als "flow_ls" ausweist: 8 von 8 stimmen überein.
 */
const LITRE_STATIONS = new Set(['2206', '2251', '2252', '2282', '2283', '2414', '2437', '2492']);

const QUERY = `PREFIX d: <${HYDRO}/dimension/>
PREFIX geo: <http://www.opengis.net/ont/geosparql#>
SELECT ?station ?name ?water ?time ?flow ?wkt WHERE {
  ?o d:station ?station ; d:measurementTime ?time ; d:discharge ?flow .
  ?station <http://schema.org/name> ?name ; geo:hasGeometry/geo:asWKT ?wkt .
  OPTIONAL { ?station <http://schema.org/containedInPlace> ?water }
}`;

const lastPart = (uri) => {
  const part = String(uri ?? '').split('/').at(-1);
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** Antwort von LINDAS → Stationen mit Abfluss in m³/s, je Station der jüngste Wert. */
export function parseDischarge(json, now = Date.now()) {
  const found = new Map();
  for (const row of json?.results?.bindings ?? []) {
    const id = lastPart(row.station?.value);
    const time = Date.parse(row.time?.value);
    const point = /POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)/i.exec(row.wkt?.value ?? '');
    const value = Number(row.flow?.value) / (LITRE_STATIONS.has(id) ? 1000 : 1);
    // Rückstau (negativ) und stehendes Wasser sind keine Quelle.
    if (!point || !(value > 0) || !(now - time < MAX_AGE_MS) || (found.get(id)?.time ?? 0) >= time) continue;
    found.set(id, { id: `bafu:${id}`, name: String(row.name?.value ?? id).trim(), water: lastPart(row.water?.value), lon: Number(point[1]), lat: Number(point[2]), flow: value, time });
  }
  return [...found.values()];
}

/** CSV von MeteoSchweiz (Strichpunkt) als Liste von Objekten. */
function parseCsv(text) {
  const [head, ...lines] = text.split(/\r?\n/).filter((line) => line.trim());
  const names = (head ?? '').split(';');
  return lines.map((line) => Object.fromEntries(line.split(';').map((value, i) => [names[i], value])));
}

/**
 * Stationsliste und aktuelle Werte → Regenstationen mit Intensität in mm/h
 * (10-Minuten-Summe `rre150z0` mal 6).
 */
export function parseRain(stationsCsv, valuesCsv, now = Date.now()) {
  const places = new Map(parseCsv(stationsCsv).map((row) => [row.station_abbr, row]));
  return parseCsv(valuesCsv).flatMap((row) => {
    const place = places.get(row['Station/Location']);
    const stamp = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(row.Date ?? '');
    const sum = Number.parseFloat(row.rre150z0);
    const [lon, lat] = [Number(place?.station_coordinates_wgs84_lon), Number(place?.station_coordinates_wgs84_lat)];
    if (!place || !stamp || !(sum >= 0) || !(lon && lat)) return [];
    const [, year, month, day, hour, minute] = stamp.map(Number);
    const time = Date.UTC(year, month - 1, day, hour, minute);
    if (!(now - time < MAX_AGE_MS)) return [];
    return [{ id: `smn:${row['Station/Location']}`, name: place.station_name, lon, lat, rain: Math.round(sum * 60) / 10, time }];
  });
}

/** Mittlere Niederschlagsrate (mm/h) der Radarzellen, die das LV95-Rechteck berührt; null ohne Daten. */
export function radarMean(values, [west, south, east, north], grid = RADAR_GRID) {
  const col = (e) => Math.floor((e - grid.eastMin) / grid.cellSize);
  const row = (n) => Math.floor((grid.northMax - n) / grid.cellSize);
  let sum = 0;
  let count = 0;
  for (let r = Math.max(0, row(north)); r <= Math.min(grid.height - 1, row(south)); r += 1)
    for (let c = Math.max(0, col(west)); c <= Math.min(grid.width - 1, col(east)); c += 1) {
      const value = values[r * grid.width + c];
      if (value !== value) continue;
      sum += value;
      count += 1;
    }
  return count ? sum / count : null;
}

/** Entfernung in km (eben in LV95). */
const distanceKm = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) / 1000;

/**
 * Die Stationen in einem Gebiet, die nächste zur Gebietsmitte zuerst.
 * @param {(lon: number, lat: number) => boolean} inside
 * @param {number[]} centre [lon, lat]
 */
export function stationsInside(stations, inside, centre) {
  const middle = wgs84ToLv95(...centre);
  const km = (station) => distanceKm(wgs84ToLv95(station.lon, station.lat), middle);
  return stations.filter(({ lon, lat }) => inside(lon, lat)).sort((a, b) => km(a) - km(b));
}

export function createWaterGauges({ fetchImpl = (...args) => globalThis.fetch(...args), clock = () => Date.now() } = {}) {
  /** Schlüssel → {at, value: Promise}; fünf Minuten gültig. */
  const kept = new Map();
  const keep = (key, load) => {
    const entry = kept.get(key);
    if (entry && clock() - entry.at < FRESH_MS) return entry.value;
    const value = load();
    kept.set(key, { at: clock(), value });
    value.catch(() => kept.delete(key));
    return value;
  };
  async function get(url, init = {}) {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }
  // Stationslisten: Latin-1; die Messwerte selbst sind ASCII.
  const latin = async (url) => new TextDecoder('latin1').decode(await (await get(url)).arrayBuffer());

  return {
    /** BAFU-Stationen mit aktuellem Abfluss (m³/s). */
    discharge: () =>
      keep('discharge', async () => {
        const body = new URLSearchParams({ query: QUERY });
        const response = await get(LINDAS, { method: 'POST', body, headers: { Accept: 'application/sparql-results+json' } });
        return parseDischarge(await response.json(), clock());
      }),
    /** Regenstationen von MeteoSchweiz mit aktueller Intensität (mm/h). */
    rain: () =>
      keep('rain', async () => {
        const nets = [['ogd-smn', 'VQHA80'], ['ogd-smn-precip', 'VQHA98']];
        const lists = await Promise.all(
          nets.map(async ([net, file]) => {
            const [stations, values] = await Promise.all([latin(`${METEO}.${net}/${net}_meta_stations.csv`), latin(`${METEO}.messwerte-aktuell/${file}.csv`)]);
            return parseRain(stations, values, clock());
          }),
        );
        return lists.flat();
      }),
    /** Radar: mittlere Rate (mm/h) über einem LV95-Rechteck und die Messzeit. */
    async radar(box) {
      const { values, time } = await keep('radar', async () => {
        // Kurz nach Mitternacht (UTC) liegt das jüngste Bild noch beim Vortag.
        for (const day of [0, 1]) {
          const response = await fetchImpl(`${STAC_COLLECTION_URL}/items/${stacItemId(new Date(clock() - day * 86_400_000))}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
          const assets = response.ok ? rzcAssets(await response.json()).filter(({ time: at }) => clock() - at.getTime() < MAX_AGE_MS) : [];
          // Das jüngste Bild ist manchmal schon verzeichnet, aber noch nicht lesbar (403).
          for (const asset of assets.slice(-3).reverse()) {
            const file = await fetchImpl(asset.href, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (file.ok) return { values: await readOdimRainRate(await file.arrayBuffer()), time: asset.time.getTime() };
          }
        }
        throw new Error('no current radar image');
      });
      const rain = radarMean(values, box);
      return rain === null ? null : { id: 'radar', rain: Math.round(rain * 10) / 10, time };
    },
  };
}
