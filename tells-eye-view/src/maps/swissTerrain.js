import * as Cesium from 'cesium';
import { ln02OffsetAtWgs84 } from '../data/lv95.js';
import {
  pointInsideSwissData,
  tileInsideSwissData,
  tileTouchesSwissData,
} from './swissTerrainModel.js';

/**
 * @file Gelände für die Kartenquelle "swisstopo 3D": der Geländedienst von
 * swisstopo (aus swissALTI3D) im Datenbereich um die Schweiz, das Weltgelände
 * der App überall sonst.
 *
 * Beide Dienste liefern Quantized Mesh im selben Kachelschema (EPSG:4326,
 * TMS), darum lässt sich je Kachel entscheiden, wer sie liefert. Die
 * swisstopo-Kacheln stehen in LN02 und werden beim Laden kachelweise um den
 * Zuschlag LN02 -> ellipsoidische Höhe angehoben (`ln02OffsetAtWgs84`, an der
 * Kachelmitte). Der Zuschlag ändert sich um höchstens ~0.15 m/km; an den
 * Kachelrändern entstehen dadurch Stufen im Zentimeter- (feine Stufen) bis
 * Meterbereich (grobe Stufen), weit unter dem Geländefehler der Stufe.
 * @module maps/swissTerrain
 */

export const SWISS_TERRAIN_URL =
  'https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/';
export const SWISS_TERRAIN_CREDIT_HTML =
  '<a href="https://www.swisstopo.admin.ch" target="_blank" rel="noopener">Terrain © swisstopo</a>';

const DEG = Cesium.Math.DEGREES_PER_RADIAN;
let warnedShape = false;

/**
 * Horizont-Prüfpunkt einer Kachel: liegt er unter dem Horizont, ist die ganze
 * Kachel verdeckt. Gerechnet für die Kachelfläche auf Maximalhöhe (darunter
 * liegende Punkte sind erst recht verdeckt).
 */
function horizonPoint(rectangle, maximumHeight, ellipsoid) {
  const positions = [];
  for (const v of [0, 0.5, 1])
    for (const u of [0, 0.5, 1])
      positions.push(
        Cesium.Cartesian3.fromRadians(
          Cesium.Math.lerp(rectangle.west, rectangle.east, u),
          Cesium.Math.lerp(rectangle.south, rectangle.north, v),
          maximumHeight,
          ellipsoid,
        ),
      );
  return new Cesium.EllipsoidalOccluder(ellipsoid).computeHorizonCullingPoint(
    positions[4],
    positions,
    new Cesium.Cartesian3(),
  );
}

/**
 * Eine swisstopo-Kachel von LN02 auf ellipsoidische Höhe heben. Die Höhen
 * eines Quantized Mesh sind zwischen Minimum und Maximum quantisiert; beide
 * zu verschieben hebt die ganze Kachel. Die Hüllkörper werden dazu neu
 * gerechnet, wie Cesium es beim Laden tut.
 * @returns {boolean} false, wenn die Kachel nicht die erwartete Form hat.
 */
export function liftSwissTile(data, rectangle, ellipsoid) {
  const minimum = data?._minimumHeight;
  const maximum = data?._maximumHeight;
  if (
    !(data instanceof Cesium.QuantizedMeshTerrainData) ||
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum)
  )
    return false;
  const offset = ln02OffsetAtWgs84(
    ((rectangle.west + rectangle.east) / 2) * DEG,
    ((rectangle.south + rectangle.north) / 2) * DEG,
    (minimum + maximum) / 2,
  );
  if (!Number.isFinite(offset)) return false;
  data._minimumHeight = minimum + offset;
  data._maximumHeight = maximum + offset;
  data._orientedBoundingBox = Cesium.OrientedBoundingBox.fromRectangle(
    rectangle,
    data._minimumHeight,
    data._maximumHeight,
    ellipsoid,
  );
  data._boundingSphere = Cesium.BoundingSphere.fromOrientedBoundingBox(
    data._orientedBoundingBox,
  );
  data._horizonOcclusionPoint = horizonPoint(
    rectangle,
    data._maximumHeight,
    ellipsoid,
  );
  return true;
}

/**
 * Verfügbarkeit des zusammengesetzten Geländes: beantwortet, was Cesium und
 * `sampleTerrainMostDetailed` von `TileAvailability` wissen wollen, je nach
 * Ort aus dem einen oder anderen Dienst.
 */
class CompositeAvailability {
  constructor(owner) {
    this._owner = owner;
  }
  computeMaximumLevelAtPosition(position) {
    const { _swiss: swiss, _world: world } = this._owner;
    const source = pointInsideSwissData(
      position.longitude * DEG,
      position.latitude * DEG,
    )
      ? swiss
      : world;
    return source.availability?.computeMaximumLevelAtPosition(position) ?? 0;
  }
  isTileAvailable(level, x, y) {
    const availability = this._owner._source(x, y, level).availability;
    // Ohne Verzeichnis (flaches Ellipsoid) gibt es jede Kachel.
    return availability ? availability.isTileAvailable(level, x, y) : true;
  }
  computeChildMaskForTile(level, x, y) {
    let mask = 0;
    // Bits wie bei Cesium: 1 = SW, 2 = SO, 4 = NW, 8 = NO (y zählt von Süden).
    if (this.isTileAvailable(level + 1, 2 * x, 2 * y)) mask |= 1;
    if (this.isTileAvailable(level + 1, 2 * x + 1, 2 * y)) mask |= 2;
    if (this.isTileAvailable(level + 1, 2 * x, 2 * y + 1)) mask |= 4;
    if (this.isTileAvailable(level + 1, 2 * x + 1, 2 * y + 1)) mask |= 8;
    return mask;
  }
  computeBestAvailableLevelOverRectangle(rectangle) {
    const { _swiss: swiss, _world: world } = this._owner;
    const source = pointInsideSwissData(
      ((rectangle.west + rectangle.east) / 2) * DEG,
      ((rectangle.south + rectangle.north) / 2) * DEG,
    )
      ? swiss
      : world;
    return (
      source.availability?.computeBestAvailableLevelOverRectangle(rectangle) ?? 0
    );
  }
}

/** Zusammengesetzter Geländeanbieter (Schnittstelle `Cesium.TerrainProvider`). */
class SwissTerrainProvider {
  constructor(swiss, world) {
    this._swiss = swiss;
    this._world = world;
    this._availability = new CompositeAvailability(this);
    this._normals =
      swiss.hasVertexNormals === true && world.hasVertexNormals === true;
    this._errorEvent = new Cesium.Event();
    this._credit = new Cesium.Credit(SWISS_TERRAIN_CREDIT_HTML);
    this._removers = [swiss, world].map((provider) =>
      provider.errorEvent?.addEventListener?.((error) =>
        this._errorEvent.raiseEvent(error),
      ),
    );
  }
  get errorEvent() {
    return this._errorEvent;
  }
  get credit() {
    return this._credit;
  }
  get tilingScheme() {
    return this._swiss.tilingScheme;
  }
  get hasWaterMask() {
    return false;
  }
  get hasVertexNormals() {
    return this._normals;
  }
  get availability() {
    return this._availability;
  }
  getLevelMaximumGeometricError(level) {
    return this._swiss.getLevelMaximumGeometricError(level);
  }
  /** swisstopo liefert nur Kacheln, die ganz im Datenbereich liegen. */
  _isSwiss(x, y, level) {
    const r = this._swiss.tilingScheme.tileXYToRectangle(x, y, level);
    return tileInsideSwissData(r.west * DEG, r.south * DEG, r.east * DEG, r.north * DEG);
  }
  _source(x, y, level) {
    return this._isSwiss(x, y, level) ? this._swiss : this._world;
  }
  getTileDataAvailable(x, y, level) {
    return this._source(x, y, level).getTileDataAvailable(x, y, level);
  }
  loadTileDataAvailability(x, y, level) {
    const r = this._swiss.tilingScheme.tileXYToRectangle(x, y, level);
    const swissToo = tileTouchesSwissData(
      r.west * DEG,
      r.south * DEG,
      r.east * DEG,
      r.north * DEG,
    );
    const own = this._source(x, y, level);
    const pending = [own.loadTileDataAvailability(x, y, level)];
    // Eine grobe Weltkachel über der Schweiz: das Verzeichnis des
    // swisstopo-Dienstes mitladen, sonst kennt niemand seine feinen Stufen.
    if (swissToo && own !== this._swiss)
      pending.push(this._swiss.loadTileDataAvailability(x, y, level));
    const waiting = pending.filter(Boolean);
    return waiting.length ? Promise.all(waiting).then(() => undefined) : undefined;
  }
  requestTileGeometry(x, y, level, request) {
    const swiss = this._isSwiss(x, y, level);
    const pending = this._source(x, y, level).requestTileGeometry(
      x,
      y,
      level,
      request,
    );
    // undefined heisst bei Cesium: gedrosselt, später erneut fragen.
    if (!pending) return pending;
    return Promise.resolve(pending).then((data) => {
      if (!data) return data;
      // Ohne gemeinsame Normalen darf keine Kachel welche tragen: der
      // Globus wählt den Shader für alle Kacheln gleich.
      if (!this._normals && data._encodedNormals)
        data._encodedNormals = undefined;
      if (swiss) {
        const rectangle = this._swiss.tilingScheme.tileXYToRectangle(x, y, level);
        const lifted = liftSwissTile(
          data,
          rectangle,
          this._swiss.tilingScheme.ellipsoid,
        );
        if (!lifted && !warnedShape) {
          warnedShape = true;
          console.warn(
            '[MapStack] swisstopo terrain tile has an unexpected shape; heights stay in LN02',
          );
        }
      }
      return data;
    });
  }
  isDestroyed() {
    return this._destroyed === true;
  }
  destroy() {
    this._destroyed = true;
    for (const remove of this._removers) remove?.();
    this._removers = [];
    for (const provider of [this._swiss, this._world])
      if (typeof provider?.destroy === 'function' && !provider.isDestroyed?.())
        provider.destroy();
  }
}

/** Ob ein Anbieter im Kachelschema des swisstopo-Dienstes liefert. */
function sharesTiling(provider) {
  const scheme = provider?.tilingScheme;
  return (
    scheme instanceof Cesium.GeographicTilingScheme &&
    scheme.getNumberOfXTilesAtLevel(0) === 2 &&
    scheme.getNumberOfYTilesAtLevel(0) === 1
  );
}

/**
 * Gelände für die Kartenquelle "swisstopo 3D" erzeugen.
 * @param {object} options
 * @param {(request: object) => Promise<{provider: object, fallback?: boolean}>} options.createWorld
 *   Fabrik des Weltgeländes der App (für alles ausserhalb der Schweiz).
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{provider: object, fallback?: boolean}>} `fallback`, wenn
 *   ein Teil fehlt; die Kartensteuerung versucht es dann später erneut.
 */
export async function createSwissTerrain({ createWorld, signal } = {}) {
  let world = null;
  let fallback = false;
  try {
    const result = await createWorld?.({ signal });
    world = result?.provider || null;
    fallback = result?.fallback === true;
  } catch (error) {
    console.warn('[MapStack] world terrain unavailable for swisstopo 3D:', error);
  }
  signal?.throwIfAborted();
  if (!world || !sharesTiling(world)) {
    // Flaches Ellipsoid ausserhalb der Schweiz; es teilt das Kachelschema.
    world = new Cesium.EllipsoidTerrainProvider();
    fallback = true;
  }
  try {
    const swiss = await Cesium.CesiumTerrainProvider.fromUrl(SWISS_TERRAIN_URL, {
      requestVertexNormals: world.hasVertexNormals === true,
    });
    signal?.throwIfAborted();
    // Das Kachelverzeichnis des Dienstes steckt in seinen Kacheln (Stufe 0
    // für die Stufen 1–10, Stufe 10 für die feineren). Die Wurzelkachel über
    // Europa holt sonst niemand, weil grobe Kacheln vom Weltgelände kommen.
    try {
      await swiss.requestTileGeometry(1, 0, 0);
    } catch (error) {
      console.warn('[MapStack] swisstopo terrain index not loaded:', error);
    }
    signal?.throwIfAborted();
    return { provider: new SwissTerrainProvider(swiss, world), fallback };
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(
      '[MapStack] swisstopo terrain unavailable, using the world terrain:',
      error,
    );
    return { provider: world, fallback: true };
  }
}
