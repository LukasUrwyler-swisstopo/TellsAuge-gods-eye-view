import { formatNumber, onLocaleChange, t } from '../i18n/index.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { fetchAssetInfo } from '../layers/swissSpecialFlights/itemInfo.js';
import { createFileSaver } from '../export/fileSaver.js';
import { bboxIntersects } from '../layers/swissSpecialFlights/model.js';
import { ASSET_PRODUCTS, assetsCovering, viewExtent } from './assets.js';

/**
 * @file Werkzeug "Exportieren" (Ribbon ▸ Analyse, links von "Importieren").
 *
 * Listet die Assets aller Befliegungen im Kartenausschnitt (alle Jahre,
 * GLAMOS und Rapid Mapping) zur Auswahl. Zwei Wege:
 *  - Herunterladen: die ganzen Dateien vom STAC-Server direkt in einen
 *    gewählten Ordner (Streaming, auch mehrere GB).
 *  - Nur den Ausschnitt: ein Windows-Skript (.bat) mit GDAL/PDAL-Befehlen,
 *    die über HTTP-Range nur den Kartenausschnitt lesen
 *    (`gdal_translate -projwin … /vsicurl/…`, `pdal translate
 *    --readers.copc.bounds`), auszuführen in der OSGeo4W-Shell.
 * Temporäre Layer (Resultate der Geoverarbeitung, z.B. DSM-DIFF) stehen
 * zuoberst, sobald sie den Ausschnitt berühren – auch ausgeschaltet. Sie
 * bieten ihre Datei über `getExport()` an und werden beim Herunterladen
 * direkt geschrieben (nicht Teil der GDAL/PDAL-Befehle).
 * @module geoprocessing/assetExport
 */

const fileName = (href) => decodeURIComponent(String(href).split('/').pop() || 'asset');

/** Ausgabeoptionen je Produkt (GDAL COG-Treiber). */
const COG_OPTIONS = {
  dsmRaster: '-co COMPRESS=DEFLATE -co PREDICTOR=FLOATING_POINT',
  hillshade: '-co COMPRESS=DEFLATE',
  dop: '-co COMPRESS=JPEG -co QUALITY=92',
  qdop: '-co COMPRESS=JPEG -co QUALITY=92',
};

/**
 * Ein Skript mit GDAL/PDAL-Befehlen für den Ausschnitt.
 * @param {object[]} assets Aus `assetsCovering`.
 * @param {number[]} bbox LV95 [Emin, Nmin, Emax, Nmax].
 * @returns {string} Windows-Batch (CRLF).
 */
export function clipCommands(assets, bbox) {
  const [xmin, ymin, xmax, ymax] = bbox.map((value) => Math.round(value));
  const lines = [
    '@echo off',
    "REM Tell's Auge - Ausschnitt der swisstopo-Spezialbefliegungen",
    `REM Ausschnitt CH1903+ / LV95 (EPSG:2056): E ${xmin} - ${xmax}, N ${ymin} - ${ymax}`,
    'REM Ausfuehren in der OSGeo4W-Shell (GDAL und PDAL), z.B. nach "call <QGIS>\\bin\\o4w_env.bat".',
    'REM Gelesen wird ueber HTTP-Range nur der Ausschnitt, nicht die ganze Datei.',
    'set GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR',
    'set CPL_VSIL_CURL_ALLOWED_EXTENSIONS=.tif',
    '',
  ];
  // In einer .bat-Datei ist % ein Variablenzeichen ("%20" in einer URL).
  const bat = (text) => String(text).replace(/%/g, '%%');
  for (const asset of assets) {
    const base = bat(fileName(asset.href).replace(/\.copc\.laz$|\.tif$/i, '').replace(/[<>:"/\\|?*]/g, '_'));
    const href = bat(asset.href);
    lines.push(`REM ${asset.date} ${asset.groupLabel} - ${asset.productLabel}`);
    if (asset.kind === 'pointcloud')
      lines.push(
        `pdal translate "${href}" "${base}_ausschnitt.laz" --readers.copc.bounds="([${xmin}, ${xmax}], [${ymin}, ${ymax}])"`,
      );
    else
      lines.push(
        `gdal_translate -of COG ${COG_OPTIONS[asset.product] || ''} -projwin ${xmin} ${ymax} ${xmax} ${ymin} -projwin_srs EPSG:2056 "/vsicurl/${href}" "${base}_ausschnitt.tif"`.replace(/\s+/g, ' '),
      );
    lines.push('');
  }
  return lines.join('\r\n');
}

/**
 * Temporäre Layer, deren Ergebnis den Ausschnitt berührt (eingeschaltet oder
 * nicht): je `{ id, title, label, file, bbox, files() }` aus `getExport()`.
 */
export function temporaryExports(dataManager, extent) {
  const list = [];
  if (!extent?.wgs84) return list;
  for (const [id, entry] of dataManager?.layers || []) {
    const { getExport, getExports } = entry?.module ?? {};
    if (typeof getExport !== 'function' && typeof getExports !== 'function') continue;
    try {
      // Mehrere Ergebnisse (z.B. DSM-DIFF): jedes als eigene Datei.
      const items = typeof getExports === 'function' ? getExports.call(entry.module) : [getExport.call(entry.module)];
      for (const item of items ?? [])
        if (item && bboxIntersects(item.bbox, extent.wgs84)) list.push(item);
    } catch (error) {
      console.warn(`[Export:${id}] getExport failed:`, error);
    }
  }
  return list;
}

export function initAssetExport({
  viewer,
  dataManager = null,
  publish,
  connect,
  index = sharedSpecialFlightIndex(),
  fetchImpl = (...args) => globalThis.fetch(...args),
  saver = createFileSaver({ id: 'gev-asset-export' }),
}) {
  let destroyed = false;
  let state = null;
  let controller = null;
  const infos = new Map();

  const chosen = () => state.assets.filter((asset) => state.selected.has(asset.id));
  const chosenTemps = () => state.temps.filter((item) => state.selected.has(item.id));

  function present() {
    if (destroyed) return;
    if (!state) {
      publish(null);
      return;
    }
    // Je Befliegung eine Gruppe, jüngste zuerst.
    const flights = [];
    for (const asset of state.assets) {
      let flight = flights.find((entry) => entry.flightId === asset.flightId);
      if (!flight) {
        flight = {
          flightId: asset.flightId,
          title: `${asset.date} · ${asset.groupLabel}`,
          area: infos.get(asset.flightId)?.Area || '',
          assets: [],
        };
        flights.push(flight);
      }
      flight.assets.push({
        id: asset.id,
        label: asset.productLabel,
        file: fileName(asset.href),
        checked: state.selected.has(asset.id),
        progress: state.progress.get(asset.id) ?? null,
      });
    }
    const count = state.selected.size;
    publish({
      open: true,
      loading: state.loading,
      // Temporäre Layer zuoberst.
      temps: state.temps.map((item) => ({
        id: item.id,
        title: item.title,
        label: item.label,
        file: item.file,
        checked: state.selected.has(item.id),
        progress: state.progress.get(item.id) ?? null,
      })),
      flights,
      products: ASSET_PRODUCTS.filter((product) =>
        state.assets.some((asset) => asset.product === product.key),
      ).map((product) => ({
        key: product.key,
        label: t(product.label),
        checked: state.assets
          .filter((asset) => asset.product === product.key)
          .every((asset) => state.selected.has(asset.id)),
      })),
      count,
      bbox: state.extent?.lv95 ?? null,
      busy: state.busy,
      commands: state.commands,
      message: state.message,
      messageKind: state.messageKind,
      canPickFolder: saver.canPickFolder,
      folder: saver.folderName(),
    });
  }

  const setMessage = (message, kind = 'info') => {
    state.message = message;
    state.messageKind = kind;
  };

  async function open() {
    if (state) {
      present();
      return;
    }
    state = {
      loading: true,
      assets: [],
      temps: [],
      selected: new Set(),
      progress: new Map(),
      busy: false,
      commands: '',
      message: '',
      messageKind: 'info',
      extent: null,
    };
    present();
    try {
      await index.ensure();
    } catch {
      /* das Verzeichnis meldet seinen Fehler selbst */
    }
    if (!state) return;
    state.extent = viewExtent(viewer);
    state.temps = temporaryExports(dataManager, state.extent);
    // Nur Assets, deren echte Ausdehnung den Ausschnitt schneidet.
    const assets = await assetsCovering(index.entries(), state.extent, undefined, { fetchImpl });
    if (!state) return;
    state.assets = assets;
    state.loading = false;
    if (!state.assets.length && !state.temps.length)
      setMessage(t('No assets of the special flights in this map view.'), 'warn');
    for (const asset of state.assets) {
      if (infos.has(asset.flightId)) continue;
      infos.set(asset.flightId, null);
      void fetchAssetInfo(asset.flightId, asset.href, { fetchImpl }).then((info) => {
        infos.set(asset.flightId, info);
        present();
      });
    }
    present();
  }

  function update(patch = {}) {
    if (!state || state.busy) return;
    if (typeof patch.toggle === 'string') {
      if (state.selected.has(patch.toggle)) state.selected.delete(patch.toggle);
      else state.selected.add(patch.toggle);
    }
    if (typeof patch.product === 'string') {
      const ids = state.assets.filter((asset) => asset.product === patch.product).map((asset) => asset.id);
      const all = ids.every((id) => state.selected.has(id));
      for (const id of ids) {
        if (all) state.selected.delete(id);
        else state.selected.add(id);
      }
    }
    if (patch.all === true) for (const item of [...state.temps, ...state.assets]) state.selected.add(item.id);
    if (patch.all === false) state.selected.clear();
    state.commands = '';
    setMessage('');
    present();
  }

  /** Ganze Dateien herunterladen (muss im Klick beginnen: Ordnerdialog). */
  function download() {
    if (!state || state.busy || !state.selected.size) return;
    const list = chosen();
    const temps = chosenTemps();
    if (!saver.canPickFolder) {
      for (const asset of list) globalThis.open?.(asset.href, '_blank', 'noopener');
      for (const item of temps)
        void item.files().then((files) => files.forEach((file) => saver.download(file.name, file.bytes, file.type)));
      setMessage(t('The browser downloads the files in new tabs.'), 'info');
      present();
      return;
    }
    const folderPending = saver.ensureFolder();
    state.busy = true;
    controller = new AbortController();
    present();
    void folderPending
      .then(async (dir) => {
        if (!dir) return;
        const clash = await saver.existing(dir, [...temps.map((item) => item.file), ...list.map((asset) => fileName(asset.href))]);
        let done = 0;
        // Temporäre Layer: im Browser geschrieben (GeoTIFF/COG).
        for (const item of temps) {
          if (clash.includes(item.file)) {
            state.progress.set(item.id, 1);
            done += 1;
            continue;
          }
          state.progress.set(item.id, null);
          setMessage(t('Writing {name} …', { name: item.file }));
          present();
          await saver.writeFiles(await item.files(), { overwrite: true });
          state.progress.set(item.id, 1);
          done += 1;
        }
        for (const asset of list) {
          const name = fileName(asset.href);
          if (clash.includes(name)) {
            state.progress.set(asset.id, 1);
            done += 1;
            continue;
          }
          await saver.saveUrl(dir, name, asset.href, {
            signal: controller.signal,
            fetchImpl,
            onProgress: (bytes, total) => {
              state.progress.set(asset.id, total ? bytes / total : null);
              setMessage(
                t('Downloading {name} … {size} MB', {
                  name,
                  size: formatNumber(bytes / 1048576, { maximumFractionDigits: 0 }),
                }),
              );
              present();
            },
          });
          state.progress.set(asset.id, 1);
          done += 1;
        }
        setMessage(
          t('Saved {count} files in "{folder}".', { count: done, folder: dir.name }) +
            (clash.length ? ` ${t('Skipped because they already exist: {files}.', { files: clash.join(', ') })}` : ''),
          'ok',
        );
      })
      .catch((error) => {
        if (!state) return;
        setMessage(
          error?.name === 'AbortError'
            ? t('Cancelled.')
            : t('Export failed: {detail}', { detail: error?.message || String(error) }),
          error?.name === 'AbortError' ? 'info' : 'error',
        );
      })
      .finally(() => {
        controller = null;
        if (!state) return;
        state.busy = false;
        present();
      });
  }

  /** Die GDAL/PDAL-Befehle für den Ausschnitt zeigen. */
  function commands() {
    if (!state || !state.selected.size) return;
    if (!state.extent) {
      setMessage(t('The map view has no extent (look at the ground).'), 'warn');
      present();
      return;
    }
    const note = chosenTemps().length
      ? ` ${t('Temporary layers are not part of the commands; save them with Download.')}`
      : '';
    if (!chosen().length) {
      state.commands = '';
      setMessage(note.trim(), 'warn');
      present();
      return;
    }
    state.commands = clipCommands(chosen(), state.extent.lv95);
    setMessage(t('Commands for the map view: copy them or save them as a .bat file.') + note);
    present();
  }

  function saveCommands() {
    if (!state?.commands) return;
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    void saver
      .writeFiles(
        [{ name: `ausschnitt_${date}.bat`, bytes: new TextEncoder().encode(state.commands), type: 'text/plain' }],
        { overwrite: true },
      )
      .then((outcome) => {
        if (!state) return;
        if (outcome.status === 'saved')
          setMessage(t('Saved {count} files in "{folder}".', { count: 1, folder: outcome.folder }), 'ok');
        else if (outcome.status === 'downloaded')
          setMessage(t('Downloaded {name}.', { name: outcome.names[0] }), 'ok');
      })
      .catch((error) => state && setMessage(t('Export failed: {detail}', { detail: error.message }), 'error'))
      .finally(present);
  }

  function close() {
    controller?.abort();
    state = null;
    present();
  }

  const disconnect = connect({
    openAssetExport: () => void open(),
    closeAssetExport: close,
    setAssetExport: update,
    downloadAssets: download,
    cancelAssetExport: () => controller?.abort(),
    showClipCommands: commands,
    saveClipCommands: saveCommands,
    chooseAssetExportFolder: () => {
      void saver.pickFolder().then(present, () => {});
    },
  });
  const offLocale = onLocaleChange(present);
  publish(null);

  return {
    open,
    close,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      controller?.abort();
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
