import { ORTHO_PRODUCTS, SPECIAL_FLIGHT_LAYERS, flightAssetsIn } from '../layers/swissSpecialFlights/model.js';

/**
 * @file Zeitachse: Befliegungen im Kartenausschnitt, die verfügbar, aber noch
 * nicht eingeschaltet sind. Sie erscheinen als offene gelbe Markierungen; ein
 * Klick schaltet ihren Layer ein und stellt die Zeit auf die Befliegung. So
 * zeigt die Achse auch ohne aktiven Layer, was es an einem Ort gibt.
 * @module time/availableFlights
 */

const SOURCE_ID = 'available-flights';
/** Nur in und um die Schweiz und nicht aus der Weltansicht. */
const REGION = [5.7, 45.6, 10.8, 48];
const MAX_WIDTH_DEG = 8;
/** Orthofoto zuerst: das zeigt am schnellsten, was da ist. */
const PRODUCTS = [...ORTHO_PRODUCTS, 'hillshade', 'dsmRaster', 'pointcloud'];
const FRONT_TRIES = 20;
const FRONT_WAIT_MS = 150;

/** Der Layer, der eine Befliegung zeigt; ein schon eingeschaltetes Produkt geht vor. */
export function layerForFlight(entry, isOn = () => false) {
  const active = new Set(SPECIAL_FLIGHT_LAYERS.filter((layer) => isOn(layer.id)).map((layer) => layer.product));
  const order = [...PRODUCTS.filter((product) => active.has(product)), ...PRODUCTS];
  for (const product of order) {
    const layer = typeof entry[product] === 'string' && SPECIAL_FLIGHT_LAYERS.find((candidate) => candidate.group === entry.group && candidate.product === product);
    if (layer) return layer;
  }
  return null;
}

/**
 * @param {object} options
 * @param {object} options.index Befliegungsverzeichnis (`entries`, `ensure`, `subscribe`)
 * @param {object} options.clock Weltzeit
 * @param {object} options.dataManager
 * @param {(layer: object) => void} [options.onShow] nach dem Einschalten (Gruppe aufklappen)
 */
export function createAvailableFlights({ index, clock, dataManager, onShow = () => {} }) {
  const isOn = (id) => Boolean(dataManager.layers.get(id)?.enabled);
  let span = null;
  let asked = false;
  const release = clock.hold(SOURCE_ID);
  const unregister = clock.register({ id: SOURCE_ID, coverage: () => span, assetsIn: () => [], showAsset: (id) => void show(id) });

  async function show(id) {
    const entry = index.entries().find((candidate) => candidate.id === id);
    const layer = entry && layerForFlight(entry, isOn);
    if (!layer) return;
    try {
      await dataManager.setEnabled(layer.id, true, { origin: 'user' });
      onShow(layer);
      // Mehrere Befliegungen im selben Jahr: diese nach vorne, sobald der Layer steht.
      const module = dataManager.layers.get(layer.id)?.module;
      for (let attempt = 0; attempt < FRONT_TRIES && !module?.runProbeAction?.('front', id); attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, FRONT_WAIT_MS));
    } catch (error) {
      console.warn('[Timeline] layer of the flight not enabled:', layer.id, error);
    }
  }

  return {
    /** Verfügbare Befliegungen in `box`, ohne jene, die ein aktiver Layer schon nennt. */
    assetsIn(box, shown = []) {
      const near = box && box[2] - box[0] <= MAX_WIDTH_DEG && box[0] < REGION[2] && box[2] > REGION[0] && box[1] < REGION[3] && box[3] > REGION[1];
      if (near && !asked) {
        asked = true;
        void Promise.resolve(index.ensure()).then(() => clock.coverageChanged()).catch((error) => {
          // Beim nächsten Ausschnitt nochmals versuchen.
          asked = false;
          console.warn('[Timeline] flight index failed:', error);
        });
      }
      const known = new Set(shown.map((asset) => asset.id));
      const usable = near ? index.entries().filter((entry) => layerForFlight(entry)) : [];
      const byId = new Map(usable.map((entry) => [entry.id, entry]));
      const inView = flightAssetsIn(usable, box);
      const before = span?.start;
      // Anfang der Achse: die älteste Befliegung überhaupt, damit sie beim Verschieben ruhig bleibt.
      span = inView.length ? { start: Math.min(...usable.map((entry) => entry.time)), end: clock.wallNow() } : null;
      if (span?.start !== before) queueMicrotask(() => clock.coverageChanged());
      return inView
        .filter((asset) => !known.has(asset.id))
        .map((asset) => ({ ...asset, source: SOURCE_ID, layer: layerForFlight(byId.get(asset.id), isOn).name, available: true }));
    },
    destroy() {
      unregister();
      release();
    },
  };
}
