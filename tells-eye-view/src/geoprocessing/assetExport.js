import { formatNumber, onLocaleChange, t } from '../i18n/index.js';
import { crsFor, crsSync } from '../data/crsRegistry.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { SPECIAL_FLIGHT_GROUP_SHORT, SPECIAL_FLIGHT_LAYERS } from '../layers/swissSpecialFlights/model.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { createFileSaver } from '../export/fileSaver.js';
import { POINT_FORMATS, RASTER_FORMATS, VECTOR_FORMATS, crsChoices, exportOf, extentOptions, heightOptions, inLv95, initExportDialog, selectedField } from '../export/exportDialog.js';
import { createCogCache, drawnAreas, lv95BoxToWgs84ForAreas, sourceAbout } from '../gisTools/rasterSources.js';
import { ringBbox } from '../gisTools/zonal.js';
import { assetsCovering, viewExtent } from './assets.js';

/**
 * @file Werkzeug "Exportieren" (Ribbon ▸ Daten).
 *
 * Listet nur, was im Contents Pane steht (Vorgabe von Lukas, 2026-12-27):
 *  - eigene Layer (temporäre, importierte, Feature-Layer, Zeichnungen), auch
 *    ausgeblendete; ihre Beschreibung kommt vom Export-Knopf der Zeile;
 *  - von den eingeschalteten Layern der Spezialbefliegungen die gezeigten
 *    Befliegungen im Kartenausschnitt.
 * Einstellungen für alle gewählten Layer: Koordinatensystem, Ausdehnung, nur
 * selektierte Features, Format, Zellgrösse … Geschrieben wird mit dem Kern des
 * Pop-ups "Export-Eigenschaften" (export/exportDialog.js). STAC-Dateien lassen
 * sich auch unverändert laden (Streaming, mehrere GB), oder als Windows-Skript
 * mit GDAL/PDAL-Befehlen, die über HTTP-Range nur den Ausschnitt lesen.
 * @module geoprocessing/assetExport
 */

const fileName = (href) => decodeURIComponent(String(href).split('/').pop() || 'asset');
/** Einstellungen, die Originaldateien nicht erfüllen können. */
const CONVERTING = ['crs', 'customEpsg', 'heights', 'extent', 'rasterFormat', 'cellSize', 'resampling', 'dataType', 'noData', 'pointFormat', 'spacing'];

const defaults = () => ({
  mode: 'original',
  crs: 'source',
  customEpsg: '',
  heights: 'auto',
  extent: 'full',
  onlySelected: false,
  rasterFormat: 'cog',
  cellSize: '',
  resampling: 'auto',
  dataType: 'auto',
  noData: '',
  vectorFormat: 'geojson',
  digits: '',
  pointFormat: 'las',
  spacing: '0',
});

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
 * @param {number} [epsg] Ausgabesystem; sonst LV95 wie die Quelle.
 * @returns {string} Windows-Batch (CRLF).
 */
export function clipCommands(assets, bbox, epsg = 2056) {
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
        `pdal translate "${href}" "${base}_ausschnitt.laz" --readers.copc.bounds="([${xmin}, ${xmax}], [${ymin}, ${ymax}])"${epsg === 2056 ? '' : ` -f filters.reprojection --filters.reprojection.out_srs="EPSG:${epsg}"`}`,
      );
    else if (epsg !== 2056)
      lines.push(
        `gdalwarp -of COG ${COG_OPTIONS[asset.product] || ''} -r bilinear -te ${xmin} ${ymin} ${xmax} ${ymax} -te_srs EPSG:2056 -t_srs EPSG:${epsg} "/vsicurl/${href}" "${base}_ausschnitt.tif"`.replace(/\s+/g, ' '),
      );
    else
      lines.push(
        `gdal_translate -of COG ${COG_OPTIONS[asset.product] || ''} -projwin ${xmin} ${ymax} ${xmax} ${ymin} -projwin_srs EPSG:2056 "/vsicurl/${href}" "${base}_ausschnitt.tif"`.replace(/\s+/g, ' '),
      );
    lines.push('');
  }
  return lines.join('\r\n');
}

/** Eigene Layer des Contents Pane mit Export-Knopf: `{ id, name, visible, descriptor }`. */
export function contentsExports(dataManager) {
  const list = [];
  for (const [id, entry] of dataManager?.layers ?? []) {
    try {
      const enabled = dataManager.isEnabled?.(id) !== false;
      for (const sub of entry?.module?.getRowControls?.()?.sublayers ?? []) {
        if (typeof sub.onExport !== 'function') continue;
        const descriptor = exportOf(sub.onExport);
        if (descriptor) list.push({ id: `layer:${id}:${sub.id}`, name: sub.name, visible: enabled && sub.visible !== false, descriptor });
      }
      // Landesweite Höhenmodelle: der Layer selbst (layers/swissHeights).
      if (enabled && entry?.module?.rasterExport) list.push({ id: `layer:${id}:raster`, name: entry.module.name, visible: true, descriptor: entry.module.rasterExport() });
    } catch (error) {
      console.warn(`[Export:${id}] layer not readable:`, error);
    }
  }
  return list;
}

export function initAssetExport({
  viewer,
  dataManager = null,
  map2d = null,
  annotations = null,
  hub = null,
  publish,
  connect,
  index = sharedSpecialFlightIndex(),
  fetchImpl = (...args) => globalThis.fetch(...args),
  saver = createFileSaver({ id: 'gev-asset-export' }),
}) {
  let destroyed = false;
  let state = null;
  let controller = null;
  let serial = 0;
  const getCog = createCogCache(fetchImpl);
  const area = () => (map2d?.active ? map2d.viewExtent?.() : null) ?? viewExtent(viewer);
  const areas = () => drawnAreas(annotations?.list?.() || []).map((item) => ({ id: item.id, name: item.name, bbox: lv95BoxToWgs84ForAreas(ringBbox(item.ring)), lv95: ringBbox(item.ring) }));
  const selectedIds = (layerId) => hub?.selectedIds?.(layerId) ?? [];

  /** Schreibt die Dateien eines Layers (Kern des Pop-ups, ohne Anzeige). */
  const writer = initExportDialog({
    register: false,
    publish: (view) => {
      if (!state?.running || !view) return;
      state.progress.set(state.running, view.progress);
      present();
    },
    viewArea: area,
    areas,
    readCopcBox,
    isSelected: (layerId, featureId) => Boolean(hub?.isSelected?.(layerId, featureId)),
    selectedIds,
    fetchImpl,
  });

  const chosen = () => state.items.filter((item) => state.selected.has(item.id));
  /** Selektierte Features eines Vektor-Layers. */
  const selectedOf = ({ vector } = {}) => (vector?.layerId ? selectedIds(vector.layerId).filter((id) => !vector.only || vector.only.includes(id)).length : 0);
  const original = (item) => Boolean(item.asset) && state.settings.mode === 'original';

  function fieldsOf(items) {
    const s = state.settings;
    const kinds = new Set(items.map((item) => item.kind));
    const fields = [];
    const select = (id, label, options, extra = {}) => fields.push({ id, type: 'select', label, value: s[id], options, ...extra });
    if (items.some((item) => item.asset))
      fields.push({
        id: 'mode',
        type: 'segmented',
        label: t('STAC files'),
        value: s.mode,
        options: [
          { value: 'original', label: t('Original files') },
          { value: 'settings', label: t('With the settings below') },
        ],
        hint: s.mode === 'original' ? t('Whole files, unchanged (LV95). Changing the coordinate system, extent or format switches to "With the settings below".') : '',
      });
    if (kinds.has('vector')) fields.push(selectedField(s.onlySelected, items.reduce((sum, item) => sum + selectedOf(item.descriptor), 0)));
    if (['raster', 'vector', 'pointcloud'].some((kind) => kinds.has(kind))) {
      const boxes = items.map((item) => item.descriptor?.bbox ?? item.asset?.bbox).filter(Boolean);
      const box = boxes.length ? boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) : null;
      select('crs', t('Output coordinate system'), [
        { value: 'source', label: t('As the source') },
        ...crsChoices(box, null).map((code) => ({ value: String(code), label: `EPSG:${code} · ${crsSync(code)?.name ?? ''}` })),
        { value: 'custom', label: t('Other EPSG code …') },
      ]);
      if (s.crs === 'custom') fields.push({ id: 'customEpsg', type: 'text', label: t('EPSG code'), value: s.customEpsg, placeholder: 'z. B. 25832' });
      if (items.some((item) => (item.asset ? ['dsmRaster', 'pointcloud'].includes(item.asset.product) : item.kind === 'pointcloud' || item.descriptor.raster?.heights))) select('heights', t('Height system'), heightOptions(inLv95(box)));
      select('extent', t('Extent'), extentOptions(areas()), { hint: kinds.has('vector') && s.extent !== 'full' ? t('Features touching the extent are exported whole.') : s.extent === 'full' && items.some((item) => item.descriptor?.viewOnly) ? t('swissALTI3D and swissSURFACE3D are always cut to the map view or a drawn area.') : '' });
    }
    const formats = (list) => list.map((entry) => ({ value: entry.id, label: t(entry.label) }));
    const auto = { value: 'auto', label: t('Automatic') };
    if (kinds.has('raster')) {
      select('rasterFormat', t('Raster format'), formats(RASTER_FORMATS));
      fields.push({ id: 'cellSize', type: 'text', lazy: true, label: t('Cell size (m; empty = source)'), value: s.cellSize, placeholder: '–' });
      select('resampling', t('Resampling'), [auto, { value: 'bilinear', label: t('Bilinear') }, { value: 'nearest', label: t('Nearest') }]);
      if (s.rasterFormat === 'cog' || s.rasterFormat === 'tif') select('dataType', t('Data type'), [auto, { value: 'float32', label: 'Float32' }, { value: 'uint16', label: 'UInt16' }, { value: 'uint8', label: 'UInt8' }]);
      if (s.rasterFormat !== 'png') fields.push({ id: 'noData', type: 'text', lazy: true, label: t('NoData value (empty = automatic)'), value: s.noData, placeholder: '–' });
    }
    if (kinds.has('vector')) {
      select('vectorFormat', t('Vector format'), formats(VECTOR_FORMATS), { hint: ['kml', 'gpx'].includes(s.vectorFormat) ? t('This format is always WGS 84 (EPSG:4326).') : '' });
      fields.push({ id: 'digits', type: 'text', lazy: true, label: t('Decimal places of coordinates (empty = automatic)'), value: s.digits, placeholder: '–' });
    }
    if (kinds.has('pointcloud')) {
      select('pointFormat', t('Point cloud format'), formats(POINT_FORMATS));
      select('spacing', t('Points'), [{ value: '0', label: t('All points') }, ...['0.5', '1', '2'].map((d) => ({ value: d, label: t('Thinned to ≈ {d}', { d: `${d} m` }) }))]);
    }
    return fields;
  }

  function present() {
    if (destroyed) return;
    if (!state) {
      publish(null);
      return;
    }
    const picked = chosen();
    publish({
      open: true,
      loading: state.loading,
      layers: state.items.map((item) => ({
        id: item.id,
        name: item.name,
        info: item.info,
        visible: item.visible,
        checked: state.selected.has(item.id),
        progress: state.progress.get(item.id) ?? null,
      })),
      // Ohne Wahl: die Einstellungen aller aufgeführten Arten.
      fields: fieldsOf(picked.length ? picked : state.items),
      count: picked.length,
      hasFiles: picked.some((item) => item.asset),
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
  const INFO = { raster: () => t('Raster'), vector: () => t('Vector'), pointcloud: () => t('Point cloud'), files: () => t('File') };

  /** Eingeschaltete Layer der Spezialbefliegungen mit den gezeigten Befliegungen. */
  const shownLayers = () =>
    SPECIAL_FLIGHT_LAYERS.map((layer) => ({ layer, module: dataManager?.layers?.get(layer.id)?.module }))
      .filter(({ layer, module }) => module?.shownFlights && dataManager.isEnabled?.(layer.id))
      .map(({ layer, module }) => ({ layer, flights: new Set(module.shownFlights()) }));
  const keyOf = (shown) => shown.map(({ layer, flights }) => `${layer.id}:${[...flights].join(',')}`).join('|');
  let shownKey = '';

  /** Die Liste aus dem Contents Pane neu lesen; die Wahl bleibt, soweit noch aufgeführt. */
  async function refresh() {
    if (!state || state.busy) return;
    const run = (serial += 1);
    const own = contentsExports(dataManager).map((item) => ({ ...item, kind: item.descriptor.kind, info: INFO[item.descriptor.kind]?.() ?? '' }));
    let shown = shownLayers();
    let assets = [];
    if (shown.length) {
      // Eigene Layer sofort zeigen; die Befliegungen brauchen das Verzeichnis.
      state.items = [...own, ...state.items.filter((item) => item.asset)];
      applyPreset();
      state.loading = true;
      present();
      try {
        await index.ensure();
      } catch {
        /* das Verzeichnis meldet seinen Fehler selbst */
      }
      // Erst mit dem Verzeichnis wissen die Layer, welche Befliegungen sie zeigen.
      shown = shownLayers();
      shownKey = keyOf(shown);
      const entries = index.entries().filter((entry) => shown.some(({ flights }) => flights.has(entry.id)));
      // Nur Assets, deren echte Ausdehnung den Ausschnitt schneidet.
      const found = await assetsCovering(entries, area(), [...new Set(shown.map(({ layer }) => layer.product))], { fetchImpl });
      assets = shown.flatMap(({ layer, flights }) =>
        found
          .filter((asset) => asset.product === layer.product && asset.group === layer.group && flights.has(asset.flightId))
          .map((asset) => ({
            id: asset.id,
            name: `${SPECIAL_FLIGHT_GROUP_SHORT[layer.group]} ${layer.panelName} · ${asset.date}${asset.area ? ` · ${asset.area}` : ''}`,
            info: fileName(asset.href),
            visible: true,
            kind: layer.product === 'pointcloud' ? 'pointcloud' : 'raster',
            layerId: layer.id,
            asset,
          })),
      );
    }
    if (!state || run !== serial || state.busy) return;
    if (!shown.length) shownKey = '';
    state.items = [...own, ...assets];
    applyPreset();
    state.preset = null;
    for (const id of [...state.selected]) if (!state.items.some((item) => item.id === id)) state.selected.delete(id);
    state.loading = false;
    if (!state.items.length) setMessage(t('No layer of the contents pane can be exported here: switch on a flight layer or add your own data. Map services such as SWISSIMAGE have no file to export.'), 'warn');
    else if (state.messageKind === 'warn') setMessage('');
    present();
  }

  /** Rechtsklick ▸ Export Data: die Einträge des Layers wählen, sobald sie gelistet sind. */
  function applyPreset() {
    const { layerId, subId, subIds } = state.preset ?? {};
    if (!layerId) return;
    for (const { id, layerId: own } of state.items) {
      if (subIds ? subIds.some((part) => id === `layer:${layerId}:${part}`) : own === layerId || (subId ? id === `layer:${layerId}:${subId}` : id.startsWith(`layer:${layerId}:`))) state.selected.add(id);
    }
  }

  /**
   * @param {{layerId?: string, subId?: string|null, subIds?: string[]|null, onlySelected?: boolean}} [preset]
   *   Layer aus dem Contents Pane, der vorausgewählt sein soll.
   */
  function open(preset = null) {
    if (preset && !state?.busy) {
      if (state) {
        state.selected.clear();
        state.settings.onlySelected = Boolean(preset.onlySelected);
      }
    }
    if (state && preset) state.preset = preset;
    if (!state) {
      state = { loading: true, items: [], selected: new Set(), settings: { ...defaults(), onlySelected: Boolean(preset?.onlySelected) }, preset, progress: new Map(), running: null, busy: false, commands: '', message: '', messageKind: 'info' };
      present();
    }
    return refresh();
  }

  function update(patch = {}) {
    if (!state || state.busy) return;
    if (typeof patch.toggle === 'string') {
      if (state.selected.has(patch.toggle)) state.selected.delete(patch.toggle);
      else state.selected.add(patch.toggle);
    }
    if (patch.all === true) for (const item of state.items) state.selected.add(item.id);
    if (patch.all === false) state.selected.clear();
    if (patch.field in state.settings) {
      state.settings[patch.field] = patch.value;
      // Umrechnen geht nicht mit den unveränderten Originaldateien.
      if (CONVERTING.includes(patch.field)) state.settings.mode = 'settings';
    }
    state.progress.clear();
    state.commands = '';
    setMessage('');
    present();
  }

  /** Eine Zahl aus einem Textfeld; leer = null. */
  function numberField(id, label, check = () => true) {
    const text = String(state.settings[id] ?? '').trim().replace(',', '.');
    if (!text) return null;
    const value = Number(text);
    if (!Number.isFinite(value) || !check(value)) throw new Error(t('Please check the field "{name}".', { name: label }));
    return value;
  }

  /** Ausgabesystem oder null (wie die Quelle). */
  function epsgOut() {
    const { crs, customEpsg } = state.settings;
    if (crs === 'source') return null;
    const code = Number(crs === 'custom' ? customEpsg : crs);
    if (!Number.isInteger(code) || code <= 0) throw new Error(t('Please enter an EPSG code.'));
    return code;
  }

  /** Die Angaben für den Schreiber je Art; prüft sie einmal vor dem Export. */
  function writerFields() {
    const s = state.settings;
    const shared = { crs: epsgOut() === null ? null : String(epsgOut()), extent: s.extent };
    const pick = (value) => (value === 'auto' ? null : value);
    return {
      raster: {
        ...shared,
        heights: s.heights,
        format: s.rasterFormat,
        cellSize: numberField('cellSize', t('Cell size'), (v) => v > 0),
        resampling: pick(s.resampling),
        dataType: pick(s.dataType),
        noData: numberField('noData', t('NoData value')),
      },
      vector: { ...shared, format: s.vectorFormat, onlySelected: s.onlySelected, digits: numberField('digits', t('Decimal places of coordinates'), (v) => v >= 0 && v <= 12) },
      pointcloud: { ...shared, heights: s.heights, format: s.pointFormat, spacing: s.spacing },
      files: {},
    };
  }

  /** Beschreibung eines Layers; STAC-Dateien werden dafür geöffnet. */
  async function descriptorOf(item) {
    if (item.descriptor) return item.descriptor;
    const { asset } = item;
    const shared = { about: () => sourceAbout({ kind: 'asset', asset }), title: item.name, baseName: fileName(asset.href).replace(/(\.copc)?\.(laz|tiff?)$/i, ''), bbox: asset.bbox };
    if (item.kind === 'pointcloud') return { ...shared, kind: 'pointcloud', sourceEpsg: 2056, pointcloud: { url: asset.href, fetchImpl } };
    const cog = await getCog(asset.href);
    const epsg = cog.epsg || 2056;
    const heights = asset.product === 'dsmRaster';
    return {
      ...shared,
      kind: 'raster',
      sourceEpsg: epsg,
      raster: { cog, crs: await crsFor(epsg, { fetchImpl }), fetchImpl, bands: cog.samples, heights, style: cog.samples >= 3 ? { mode: 'rgb', min: [0, 0, 0], max: [255, 255, 255] } : asset.product === 'dsmDiff' ? { ramp: 'rdbu', min: [-5], max: [5] } : null },
    };
  }

  /** Exportieren (muss im Klick beginnen: Ordnerdialog). */
  function download() {
    if (!state || state.busy || !state.selected.size) return;
    let settings;
    try {
      settings = writerFields();
    } catch (error) {
      setMessage(error.message, 'error');
      present();
      return;
    }
    const list = chosen();
    const folderPending = saver.canPickFolder ? saver.ensureFolder() : Promise.resolve(null);
    state.busy = true;
    state.commands = '';
    const own = new AbortController();
    controller = own;
    present();
    void folderPending
      .then(async (dir) => {
        if (saver.canPickFolder && !dir) return;
        const skipped = [];
        const failed = [];
        const used = new Set();
        let done = 0;
        for (const item of list) {
          if (own.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          try {
            if (original(item)) done += await saveOriginal(item, dir, own.signal, skipped);
            else {
              state.running = item.id;
              state.progress.set(item.id, null);
              setMessage(t('Writing {name} …', { name: item.name }));
              present();
              const descriptor = await descriptorOf(item);
              // Gleichnamige Layer nicht übereinander schreiben.
              const base = descriptor.baseName || descriptor.title;
              let name = base;
              for (let n = 2; used.has(name); n += 1) name = `${base}_${n}`;
              used.add(name);
              const files = await writer.filesFor(descriptor, { ...settings[item.kind], name }, { signal: own.signal });
              if (own.signal.aborted) throw new DOMException('Aborted', 'AbortError');
              const result = await saver.writeFiles(files);
              if (result.status === 'exists') skipped.push(...result.names);
              else done += files.length;
              state.progress.set(item.id, 1);
            }
          } catch (error) {
            if (error?.name === 'AbortError' || own.signal.aborted) throw error;
            console.warn('[Export] failed:', item.name, error);
            failed.push(`${item.name}: ${error?.message || error}`);
            state.progress.delete(item.id);
          } finally {
            if (state) state.running = null;
          }
        }
        setMessage(
          [
            dir ? t('Saved {count} files in "{folder}".', { count: done, folder: dir.name }) : t('Downloaded {count} files.', { count: done }),
            skipped.length ? t('Skipped because they already exist: {files}.', { files: skipped.join(', ') }) : '',
            failed.length ? t('Not exported: {list}', { list: failed.join(' · ') }) : '',
          ].filter(Boolean).join(' '),
          failed.length ? 'error' : skipped.length ? 'warn' : 'ok',
        );
      })
      .catch((error) => {
        if (!state) return;
        const cancelled = error?.name === 'AbortError';
        setMessage(cancelled ? t('Cancelled.') : t('Export failed: {detail}', { detail: error?.message || String(error) }), cancelled ? 'info' : 'error');
      })
      .finally(() => {
        if (controller === own) controller = null;
        if (!state) return;
        state.busy = false;
        present();
      });
  }

  /** Eine STAC-Datei unverändert laden (Streaming in den Ordner, sonst im Browser). */
  async function saveOriginal(item, dir, signal, skipped) {
    const name = fileName(item.asset.href);
    if (!dir) {
      globalThis.open?.(item.asset.href, '_blank', 'noopener');
      return 1;
    }
    if ((await saver.existing(dir, [name])).length) {
      skipped.push(name);
      state.progress.set(item.id, 1);
      return 0;
    }
    await saver.saveUrl(dir, name, item.asset.href, {
      signal,
      fetchImpl,
      onProgress: (bytes, total) => {
        if (!state) return;
        state.progress.set(item.id, total ? bytes / total : null);
        setMessage(t('Downloading {name} … {size} MB', { name, size: formatNumber(bytes / 1048576, { maximumFractionDigits: 0 }) }));
        present();
      },
    });
    state?.progress.set(item.id, 1);
    return 1;
  }

  /** Die GDAL/PDAL-Befehle für den Ausschnitt zeigen. */
  function commands() {
    if (!state || !state.selected.size) return;
    const files = chosen().filter((item) => item.asset);
    const drawn = areas().find((item) => `area:${item.id}` === state.settings.extent);
    const box = drawn?.lv95 ?? area()?.lv95;
    state.commands = '';
    try {
      if (!box) setMessage(t('The map view has no extent (look at the ground).'), 'warn');
      else if (!files.length) setMessage(t('Own layers are not part of the commands; save them with Export.'), 'warn');
      else {
        state.commands = clipCommands(files.map((item) => item.asset), box, epsgOut() ?? 2056);
        setMessage(t('Commands for the map view: copy them or save them as a .bat file.') + (files.length < state.selected.size ? ` ${t('Own layers are not part of the commands; save them with Export.')}` : ''));
      }
    } catch (error) {
      setMessage(error.message, 'error');
    }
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
    controller = null;
    state = null;
    present();
  }

  // Die Liste folgt dem Contents Pane, der Selektion und dem Ausschnitt.
  let pending = null;
  const later = () => {
    if (!state || state.busy) return;
    clearTimeout(pending);
    pending = setTimeout(() => void refresh(), 300);
  };
  // Ein Wechsel auf der Zeitachse meldet sich nicht: die gezeigten Befliegungen vergleichen.
  const watch = setInterval(() => {
    if (state && !state.busy && !state.loading && keyOf(shownLayers()) !== shownKey) later();
  }, 1000);
  watch.unref?.();
  const offs = [
    dataManager?.subscribe?.(later),
    hub?.subscribe?.(later),
    annotations?.onChange?.(later),
    viewer?.camera?.moveEnd?.addEventListener?.(later),
    map2d?.onMoveEnd?.(later),
  ];

  const disconnect = connect({
    openAssetExport: (preset) => void open(preset?.layerId ? preset : null),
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
    refresh,
    close,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      controller?.abort();
      clearTimeout(pending);
      clearInterval(watch);
      for (const off of offs) if (typeof off === 'function') off();
      writer.destroy();
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
