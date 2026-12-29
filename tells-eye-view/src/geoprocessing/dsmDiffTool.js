import * as Cesium from 'cesium';
import { rememberAssetExtent } from '../ui/zoomToLayer.js';
import { formatNumber, onLocaleChange, t } from '../i18n/index.js';
import { openCog } from '../data/cogReader.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { fetchAssetInfo } from '../layers/swissSpecialFlights/itemInfo.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { createFileSaver } from '../export/fileSaver.js';
import { worldFile } from '../export/geotiff.js';
import { assetYearLabel, assetsCovering, viewExtent } from './assets.js';
import {
  DIFF_RESOLUTIONS,
  MAX_DIFF_PIXELS,
  alignedGrid,
  autoResolution,
  cogExtent,
  computeDsmDiff,
  diffStatistics,
  intersectBbox,
} from './dsmDiff.js';
import { computeMixedDiff, diffArea, lv95Cog } from './mixedDiff.js';
import { layerRasters, onImportsChange, resolutionChoices as steps, sourceAbout } from '../gisTools/rasterSources.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { advanced, numberOrNull } from '../gisTools/environment.js';
import { clipField, takeClip } from '../gisTools/clipAreas.js';
import { drawnAreas, maskGrid } from '../gisTools/rasterSources.js';
import { ringBbox } from '../gisTools/zonal.js';
import { areaKey } from './viewFocus.js';
import { crsSync } from '../data/crsRegistry.js';
import { DEFAULT_DIFF_OPACITY, DSM_DIFF_LAYER_ID, dsmDiffTiff, formatVolume } from './dsmDiffLayer.js';

/**
 * @file Werkzeug "DSM-Differenz" (Ribbon ▸ Geoverarbeitung).
 *
 * Im Bereich "Werkzeuge" (DsmDiffPanel.vue): DSM-1 und DSM-2 aus allen
 * DSM-Rastern der Spezialbefliegungen (alle Jahre, GLAMOS und Rapid Mapping)
 * mit Daten im Kartenausschnitt, dazu importierte und berechnete Höhenraster
 * in jedem Koordinatensystem (mixedDiff.js) – unabhängig davon, welche Layer im Contents
 * Pane an sind –, Zellgrösse, Name des Ergebnisses und Transparenz wählen,
 * DSM-1 minus DSM-2 rechnen (geoprocessing/dsmDiff.js). Jedes Ergebnis wird
 * ein temporärer Layer unter "DSM-DIFF" (mehrere nebeneinander), aufgelistet
 * im Pane und im Contents Pane, je mit Auge, Transparenz und Papierkorb.
 * Export als COG oder als TIFF mit World-File (.tfw), beide LV95 (EPSG:2056).
 * @module geoprocessing/dsmDiffTool
 */

const TEMP_GROUP_KEY = 'group:Temporary layers';
const fileDate = (date) => date.replaceAll('-', '');
/** Vorgabe der Transparenz neuer Ergebnisse in %. */
const DEFAULT_TRANSPARENCY = Math.round((1 - DEFAULT_DIFF_OPACITY) * 100);

export function initDsmDiffTool({
  viewer,
  dataManager,
  map2d = null,
  annotations = null,
  publish,
  connect,
  index = sharedSpecialFlightIndex(),
  fetchImpl: baseFetch = (...args) => globalThis.fetch(...args),
  saver = createFileSaver({ id: 'gev-dsm-diff' }),
}) {
  const imports = () => dataManager.layers.get(IMPORTED_LAYERS_ID)?.module ?? null;
  // Lesen wie die Importe: lokale Dateien und signierte Adressen.
  const fetchImpl = (url, init) => (imports()?.fetch ? imports().fetch(url, init) : baseFetch(url, init));
  let destroyed = false;
  // Neue oder gelöschte Polygone: die Clipping-Auswahl nachführen.
  const offAreas = annotations?.onChange?.(() => state && state.stage !== 'busy' && present());
  let offImports = null;
  let state = null;
  let controller = null;
  let offMove = null;
  let offMove2d = null;
  let offIndex = null;
  /** Verzeichnisstand der aktuellen Liste (neu einlesen → neue Liste). */
  let listedFrom = null;
  let assetsToken = 0;
  const cogs = new Map();
  /** Gelesene COG-Köpfe (href → cog), für die Grössenschätzung vor dem Rechnen. */
  const heads = new Map();
  const infos = new Map();

  /** Der Ausschnitt von Globus oder 2D-Karte. */
  const viewNow = () => (map2d?.active ? map2d.viewExtent?.() : viewExtent(viewer));
  /** Maske: die gewählte gezeichnete Fläche im System `work`, oder null. */
  const maskIn = (work) => (state?.maskId ? (drawnAreas(annotations?.list?.() || [], undefined, work.forward).find((entry) => entry.id === state.maskId)?.ring ?? null) : null);
  const cutToMask = (bbox, work) => {
    const ring = bbox && maskIn(work);
    return ring ? intersectBbox(bbox, ringBbox(ring)) : bbox;
  };
  /** Auf den Ausschnitt begrenzt? Ein Clip-Polygon geht vor. */
  const inView = () => state.clip && !state.maskId;
  const layer = () => dataManager.layers.get(DSM_DIFF_LAYER_ID)?.module ?? null;
  /** Abmeldung von den Änderungen der Ergebnisse (Contents Pane). */
  let offResults = null;
  const results = () => {
    const module = layer();
    if (module && !offResults) offResults = module.subscribe?.(() => present()) ?? (() => {});
    return module?.getResults?.() ?? [];
  };
  /** Für das Pane: die Ergebnisse mit Transparenz in %. */
  const resultViews = () =>
    results()
      .slice()
      .reverse()
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        visible: entry.visible,
        transparency: Math.round((1 - entry.opacity) * 100),
        summary: entry.summary,
      }));
  /** Vorgeschlagener Name: DSM-DIFF_JJJJMMTT_minus_JJJJMMTT. */
  const defaultName = () => {
    const a = assetById(state?.aId);
    const b = assetById(state?.bId);
    return a && b ? `DSM-DIFF_${fileDate(a.date)}_minus_${fileDate(b.date)}` : 'DSM-DIFF';
  };
  const getCog = (href) => {
    if (!cogs.has(href))
      cogs.set(
        href,
        openCog(href, { fetchImpl }).catch((error) => {
          cogs.delete(href);
          throw error;
        }),
      );
    return cogs.get(href);
  };
  const assetById = (id) => state?.assets.find((asset) => asset.id === id) ?? null;
  /** Importierte und berechnete Höhenraster im Ausschnitt, in der Form der Befliegungs-Assets. */
  const layerAssets = () => {
    const { front, unnamed } = layerRasters({ area: state?.extent ?? null, dataManager, imports: imports() });
    return [...front, ...unnamed]
      .filter((source) => !source.difference)
      .map((source) => ({
        id: source.id,
        source,
        national: Boolean(source.national),
        label: source.label,
        flightId: source.name,
        groupLabel: source.name,
        area: source.name,
        date: source.dataDate?.start ? source.dataDate.start.slice(0, source.dataDate.year ? 4 : 10) : source.name.slice(0, 40),
        time: source.dataDate?.start ? Date.parse(source.dataDate.start) : Number.NaN,
        href: source.source?.url ?? '',
      }));
  };
  /** Quelle und (bei Befliegungen) gelesener Kopf eines Assets. */
  const inputOf = (asset) => ({ source: asset.source ?? { kind: 'asset', asset }, cog: asset.source ? null : heads.get(asset.href) });
  const labelOf = (asset) => asset.label ?? assetYearLabel(asset, infos.get(asset.flightId)?.Area);
  /** Asset-Beschreibung (Gebiet, Bezugssystem), einmal je Befliegung. */
  const infoOf = (asset) => {
    if (asset.source) return Promise.resolve(null);
    if (!infos.has(asset.flightId))
      infos.set(
        asset.flightId,
        fetchAssetInfo(asset.flightId, asset.href, { fetchImpl }).then((info) => {
          infos.set(asset.flightId, info);
          present();
          return info;
        }),
      );
    return Promise.resolve(infos.get(asset.flightId));
  };

  /** Die Köpfe beider gewählten DSM lesen (im Hintergrund), dann neu zeigen. */
  function loadHeads() {
    for (const asset of [assetById(state?.aId), assetById(state?.bId)]) {
      if (!asset || asset.source || heads.has(asset.href)) continue;
      void getCog(asset.href).then(
        (cog) => {
          heads.set(asset.href, cog);
          present();
        },
        () => {},
      );
    }
  }

  /**
   * Das Rechengebiet nach der aktuellen Wahl: Überlappung der beiden DSM
   * (sobald ihre Köpfe da sind), mit "Nur Kartenausschnitt" geschnitten mit
   * dem Ausschnitt. `native`: die gröbere der beiden Auflösungen.
   */
  function area() {
    const a = assetById(state.aId);
    const b = assetById(state.bId);
    const ready = (asset) => asset && (asset.source || heads.has(asset.href));
    if ((a?.source || b?.source) && ready(a) && ready(b))
{
      const info = diffArea(inputOf(a), inputOf(b), inView() ? state.extent?.wgs84 ?? null : null);
      return { ...info, bbox: cutToMask(info.bbox, info.work), known: true };
    }
    const cogA = a && heads.get(a.href);
    const cogB = b && heads.get(b.href);
    const view = inView() ? state.extent?.lv95 ?? null : null;
    if (cogA && cogB) {
      let bbox = intersectBbox(cogExtent(cogA), cogExtent(cogB));
      if (bbox && view) bbox = intersectBbox(bbox, view);
      bbox = cutToMask(bbox, crsSync(2056));
      return { bbox, native: Math.max(cogA.pixelSize, cogB.pixelSize), known: true };
    }
    return { bbox: view, native: null, known: false };
  }

  /** Feinste Zellgrösse, die ins Limit passt; bei groben Importen ab deren Auflösung. */
  const finestOf = (bbox, native) =>
    native > DIFF_RESOLUTIONS.at(-1)
      ? (steps(native).find((res) => {
          const grid = alignedGrid(bbox, res);
          return grid.width * grid.height <= MAX_DIFF_PIXELS;
        }) ?? null)
      : autoResolution(bbox, native ?? DIFF_RESOLUTIONS[0]);

  /** Zellgrössen mit Rastergrösse; zu gross bzw. feiner als die Daten gesperrt. */
  function resolutionChoices(info) {
    // Gröbere Importe (z.B. 30 m): Stufen ab ihrer Zellgrösse.
    const sizes = info.native > DIFF_RESOLUTIONS.at(-1) ? steps(info.native) : DIFF_RESOLUTIONS;
    const choices = sizes.map((res) => {
      const choice = { id: String(res), res, label: `${formatNumber(res)} m`, disabled: false, reason: null };
      if (!info.bbox) return choice;
      const grid = alignedGrid(info.bbox, res);
      choice.cells = grid.width * grid.height;
      choice.label += ` · ${formatNumber(grid.width)} × ${formatNumber(grid.height)}`;
      if (info.native && res < info.native - 1e-9) {
        choice.disabled = true;
        choice.reason = 'fine';
        choice.label += ` – ${t('finer than the data')}`;
      } else if (choice.cells > MAX_DIFF_PIXELS) {
        choice.disabled = true;
        choice.reason = 'large';
        choice.label += ` – ${t('too large')}`;
      }
      return choice;
    });
    const finest = info.bbox ? finestOf(info.bbox, info.native) : null;
    return [
      {
        id: 'auto',
        res: finest,
        label: finest
          ? t('Automatic (finest possible: {res} m)', { res: formatNumber(finest) })
          : t('Automatic (finest possible)'),
        disabled: Boolean(info.bbox) && !finest,
        reason: info.bbox && !finest ? 'large' : null,
      },
      ...choices,
    ];
  }

  /** Warum die gewählte Zellgrösse nicht geht, und was hilft. */
  function limitHint(choice, info) {
    if (!choice?.disabled) return '';
    if (choice.reason === 'fine')
      return t('The DSMs have {native} m cells; a finer cell size adds nothing. Choose {native} m or larger.', {
        native: formatNumber(info.native),
      });
    const res = choice.res ?? DIFF_RESOLUTIONS.at(-1);
    const side = (Math.sqrt(MAX_DIFF_PIXELS) * res) / 1000;
    return t('{res} m would need {cells} million cells here (at most {max} million). Zoom in to about {side} × {side} km or choose a larger cell size.', {
      res: formatNumber(res),
      cells: formatNumber((choice.cells ?? 0) / 1e6, { maximumFractionDigits: 0 }),
      max: formatNumber(MAX_DIFF_PIXELS / 1e6),
      side: formatNumber(side, { maximumFractionDigits: 1 }),
    });
  }

  function present() {
    if (destroyed) return;
    if (!state) {
      annotations?.release?.('dsm-diff');
      // Geschlossen: nur die Ergebnisse (Liste im Pane).
      const list = resultViews();
      publish(list.length ? { open: false, results: list } : null);
      return;
    }
    const clipping = clipField(annotations, { owner: 'dsm-diff', id: 'maskId', value: state.maskId, label: t('Clipping polygon (optional)'), base: [{ value: '', label: t('No clipping') }] });
    if (!clipping.options.some((option) => option.value === state.maskId)) state.maskId = '';
    const info = area();
    const resolutions = resolutionChoices(info);
    const chosen = resolutions.find((choice) => choice.id === state.resolution) ?? resolutions[0];
    const km = (value) => formatNumber(value / 1000, { maximumFractionDigits: 1 });
    const areaText = info.bbox
      ? t('Area: {w} × {h} km ({source})', {
          w: km(info.bbox[2] - info.bbox[0]),
          h: km(info.bbox[3] - info.bbox[1]),
          source: info.known
            ? state.maskId
              ? t('overlap of the two DSMs within the polygon')
              : state.clip
              ? t('overlap of the two DSMs within the map view')
              : t('whole overlap of the two DSMs')
            : t('map view'),
        })
      : info.known
        ? t('The two DSMs do not overlap here')
        : '';
    publish({
      open: true,
      stage: state.stage,
      loading: state.loading,
      assets: state.assets.map((asset) => ({ id: asset.id, label: labelOf(asset) })),
      aId: state.aId,
      bId: state.bId,
      resolution: state.resolution,
      resolutions: resolutions.map(({ id, label, disabled }) => ({ id, label, disabled })),
      areaText,
      clipping,
      advanced: advancedFields(),
      limitHint: limitHint(chosen, info),
      clip: state.clip,
      progress: state.progress,
      message: state.message,
      messageKind: state.messageKind,
      summary: state.summary,
      outputName: state.outputName || defaultName(),
      transparency: state.transparency,
      results: resultViews(),
      resultId: state.resultId,
      exportFormat: state.exportFormat,
      exportName: state.exportName,
      exportStatus: state.exportStatus,
      exportStatusKind: state.exportStatusKind,
      canPickFolder: saver.canPickFolder,
      folder: saver.folderName(),
      canCompute:
        Boolean(state.aId && state.bId && state.aId !== state.bId) &&
        state.stage !== 'busy' &&
        !chosen?.disabled &&
        !(info.known && !info.bbox),
    });
  }

  const setMessage = (message, kind = 'info') => {
    state.message = message;
    state.messageKind = kind;
  };

  /**
   * Die DSM-Raster (GLAMOS und Rapid Mapping) aller Jahre mit Daten im
   * Kartenausschnitt (Footprint aus dem Verzeichnis). Eine gültige Wahl
   * bleibt; sonst die jüngste minus die zweitjüngste Befliegung.
   */
  async function refreshAssets() {
    if (!state) return;
    const token = ++assetsToken;
    const entries = index.entries();
    listedFrom = entries;
    state.loading = true;
    present();
    // Das Verzeichnis wird erst eingelesen: die Liste kommt mit ihm.
    if (!entries.length && index.status?.().loading && layerAssets().length < 2) return;
    let assets = [];
    try {
      assets = await assetsCovering(entries, state.extent, ['dsmRaster'], { fetchImpl });
    } catch (error) {
      console.warn('[DSM-DIFF] asset list failed:', error);
    }
    if (!state || token !== assetsToken || state.stage === 'busy') return;
    // Vorgabe: zwei Befliegungen, sonst mit den Importen; diese stehen zuoberst.
    const own = layerAssets();
    // swissSURFACE3D und swissALTI3D stehen zuoberst, sind aber nur Vorgabe, wenn sonst etwas fehlt.
    const mine = own.filter((asset) => !asset.national);
    const preferred = [...(assets.length >= 2 ? [...assets, ...mine] : [...mine, ...assets]), ...own.filter((asset) => asset.national)];
    assets = [...own, ...assets];
    // Von Hand gewählte DSM bleiben, auch ausserhalb des Ausschnitts (am Ende der Liste).
    if (state.picked)
      for (const id of [state.aId, state.bId]) {
        const kept = state.assets.find((asset) => asset.id === id && !asset.source);
        if (kept && !assets.some((asset) => asset.id === id)) assets.push(kept.outside ? kept : { ...kept, outside: true, label: `${labelOf(kept)} · ${t('outside the map view')}` });
      }
    state.assets = assets;
    state.loading = false;
    const has = (id) => assets.some((asset) => asset.id === id);
    if (!state.picked || !has(state.aId)) state.aId = preferred[0]?.id ?? null;
    if (!state.picked || !has(state.bId) || state.bId === state.aId) {
      // Möglichst dasselbe Gebiet, sonst das nächste in der Liste.
      const first = assets.find((asset) => asset.id === state.aId);
      const others = preferred.filter((asset) => asset.id !== state.aId);
      state.bId = (others.find((asset) => first && !first.source && !asset.source && areaKey(asset.area) === areaKey(first.area)) ?? others[0])?.id ?? null;
    }
    if (state.stage !== 'result')
      setMessage(
        assets.length >= 2
          ? ''
          : assets.length
            ? t('Only one elevation raster in this view. Zoom out, move the map or import a second one.')
            : t('No elevation raster in this view. Move the map to a special flight (Switzerland › swisstopo) or import one.'),
        'warn',
      );
    loadInfos();
    loadHeads();
    present();
  }

  /**
   * Beschreibungen nachladen: für die Beschriftung nur, wo das Verzeichnis
   * kein Gebiet kennt (älterer Stand); für die gewählten DSM immer
   * (Bezugssystem, Warnung beim Rechnen).
   */
  function loadInfos() {
    for (const asset of state.assets)
      if (!asset.source && (!asset.area || asset.id === state.aId || asset.id === state.bId)) void infoOf(asset);
  }

  async function open() {
    if (state) {
      present();
      return;
    }
    state = {
      stage: 'options',
      loading: true,
      assets: [],
      aId: null,
      bId: null,
      resolution: 'auto',
      clip: true,
      // Erweiterte Einstellungen.
      lod: '',
      offset: '',
      maxChange: '',
      maskId: '',
      picked: false,
      progress: 0,
      message: '',
      messageKind: 'info',
      summary: null,
      exportFormat: 'cog',
      exportName: '',
      exportStatus: '',
      exportStatusKind: 'info',
      overwrite: false,
      // Name des Ergebnisses (leer: Vorschlag aus den Daten) und Transparenz in %.
      outputName: '',
      transparency: DEFAULT_TRANSPARENCY,
      resultId: null,
    };
    state.extent = viewNow();
    present();
    // Der Kartenausschnitt und die Liste folgen der Kamera und dem
    // Verzeichnis (erstes Einlesen, Erneuerung im Hintergrund), solange der
    // Dialog offen ist – auch schon, während das Verzeichnis noch lädt.
    offMove?.();
    offMove = viewer.camera.moveEnd.addEventListener(() => {
      if (!state || state.stage === 'busy') return;
      state.extent = viewNow() ?? state.extent;
      void refreshAssets();
      present();
    });
    offMove2d?.();
    offMove2d = map2d?.onMoveEnd?.(() => {
      if (!state || state.stage === 'busy' || !map2d.active) return;
      state.extent = viewNow() ?? state.extent;
      void refreshAssets();
    });
    offIndex?.();
    offIndex =
      index.subscribe?.(() => {
        if (!state || state.stage === 'busy' || index.entries() === listedFrom) return;
        void refreshAssets();
      }) ?? null;
    offImports?.();
    offImports = onImportsChange(imports(), () => {
      if (state && state.stage !== 'busy') void refreshAssets();
    });
    try {
      await index.ensure();
    } catch {
      /* das Verzeichnis meldet seinen Fehler selbst */
    }
    if (!state) return;
    state.extent = viewNow() ?? state.extent;
    await refreshAssets();
  }

  function update(patch = {}) {
    if (!state || state.stage === 'busy') return;
    if (typeof patch.aId === 'string') state.aId = patch.aId;
    if (typeof patch.bId === 'string') state.bId = patch.bId;
    if (typeof patch.resolution === 'string') state.resolution = patch.resolution;
    if (typeof patch.clip === 'boolean') state.clip = patch.clip;
    for (const key of ['lod', 'offset', 'maxChange']) if (typeof patch[key] === 'string') state[key] = patch[key].slice(0, 80);
    if (typeof patch.maskId === 'string') takeClip(annotations, 'dsm-diff', patch.maskId, (next) => state && (state.maskId = next), present);
    // Von Hand gewählt: bleibt, wenn die Karte weiterzieht.
    if (patch.aId || patch.bId) state.picked = true;
    if (patch.exportFormat === 'cog' || patch.exportFormat === 'tiff') state.exportFormat = patch.exportFormat;
    if (typeof patch.exportName === 'string') state.exportName = patch.exportName.slice(0, 120);
    if (typeof patch.outputName === 'string') state.outputName = patch.outputName.slice(0, 120);
    if (patch.transparency !== undefined && Number.isFinite(Number(patch.transparency)))
      state.transparency = Math.min(95, Math.max(0, Math.round(Number(patch.transparency))));
    if ('aId' in patch || 'bId' in patch || 'resolution' in patch || 'clip' in patch || 'maskId' in patch) {
      if (state.stage === 'result') state.stage = 'options';
      setMessage('');
    }
    if ('aId' in patch || 'bId' in patch) loadHeads();
    state.overwrite = false;
    state.exportStatus = '';
    present();
  }

  /** Erweiterte Einstellungen auf das Ergebnis: Versatz, Ausreisser, Nachweisgrenze, Maske. */
  function adjust(result, maskRing) {
    const [offset, lod, limit] = [numberOrNull(state.offset) ?? 0, numberOrNull(state.lod) ?? 0, numberOrNull(state.maxChange) ?? Infinity];
    if (!offset && !(lod > 0) && limit === Infinity && !maskRing) return;
    const { values } = result;
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i] + offset;
      values[i] = Math.abs(v) > limit ? Number.NaN : Math.abs(v) < lod ? 0 : v;
    }
    maskGrid(result, { maskRing });
    result.stats = diffStatistics(values, result.res);
  }

  /** Felder nur im Pop-up des Werkzeugs (ToolWindow.vue). */
  function advancedFields() {
    return [
      advanced({ id: 'lod', type: 'text', lazy: true, label: t('Level of detection (m): smaller height changes count as 0'), value: state.lod, placeholder: '0', hint: t('E.g. 0.2 m: noise of the two DSMs does not enter the volumes; mean and standard deviation are then calculated with 0, too.') }, ''),
      advanced({ id: 'offset', type: 'text', lazy: true, label: t('Height offset added to the difference (m)'), value: state.offset, placeholder: '0', hint: t('Corrects a constant shift, e.g. measured on stable ground.') }, ''),
      advanced({ id: 'maxChange', type: 'text', lazy: true, label: t('Outliers: height changes above (m) become NoData'), value: state.maxChange, placeholder: '–' }, ''),
    ];
  }

  async function compute() {
    if (!state || state.stage === 'busy') return;
    const a = assetById(state.aId);
    const b = assetById(state.bId);
    if (!a || !b || a.id === b.id) return;
    // Der aktuelle Ausschnitt (nicht der beim Öffnen des Dialogs).
    state.extent = viewNow() ?? state.extent;
    state.stage = 'busy';
    state.progress = 0;
    setMessage(t('Reading the file headers …'));
    present();
    controller = new AbortController();
    try {
      const [headA, headB, infoA, infoB] = await Promise.all([a.source ? null : getCog(a.href), b.source ? null : getCog(b.href), infoOf(a), infoOf(b)]);
      if (headA) heads.set(a.href, headA);
      if (headB) heads.set(b.href, headB);
      // Mit einem Import oder Ergebnis: eigene Lage und Zellgrösse je Raster.
      const mixed = Boolean(a.source || b.source);
      const cogA = lv95Cog(inputOf(a).source, headA);
      const cogB = lv95Cog(inputOf(b).source, headB);
      let bbox;
      let native;
      let work = null;
      if (mixed) ({ bbox, native, work } = diffArea(inputOf(a), inputOf(b), inView() ? state.extent?.wgs84 ?? null : null));
      else {
        bbox = intersectBbox(cogExtent(cogA), cogExtent(cogB));
        if (bbox && inView() && state.extent) bbox = intersectBbox(bbox, state.extent.lv95);
        native = Math.max(cogA.pixelSize, cogB.pixelSize);
      }
      bbox = cutToMask(bbox, work ?? crsSync(2056));
      if (!bbox) throw new Error(t('The two DSMs do not overlap here'));
      const res =
        state.resolution === 'auto'
          ? finestOf(bbox, native)
          : Number(state.resolution);
      if (!res) throw new Error(t('The area is too large. Zoom in or choose a larger cell size.'));
      const grid = alignedGrid(bbox, res);
      if (grid.width * grid.height > MAX_DIFF_PIXELS) {
        // Die Kamera hat sich bewegt: den Dialog mit der Begründung zeigen.
        state.stage = 'options';
        setMessage(
          limitHint(resolutionChoices({ bbox, native, known: true }).find((choice) => choice.id === String(res)), { bbox, native }),
          'warn',
        );
        return;
      }
      const srsA = infoA?.SourceReferenceSystem;
      const srsB = infoB?.SourceReferenceSystem;
      const run = {
        bbox,
        res,
        signal: controller.signal,
        onProgress: (share, phase) => {
          if (!state) return;
          state.progress = share;
          setMessage(
            phase === 'load'
              ? t('Loading the DSM tiles … {percent} %', { percent: Math.round(share * 100) })
              : t('Calculating DSM-1 minus DSM-2 … {percent} %', { percent: Math.round(share * 100) }),
          );
          present();
        },
      };
      const result =
        cogA && cogB && (work?.epsg ?? 2056) === 2056
          ? await computeDsmDiff({ ...run, cogA, cogB, fetchImpl })
          : await computeMixedDiff({ getCog, fetchImpl }, { ...run, a: inputOf(a), b: inputOf(b), work });
      if (!state) return;
      adjust(result, maskIn(work ?? crsSync(2056)));
      if (!result.stats.count) throw new Error(t('No cells are left: check the clipping polygon and the limits in the advanced settings.'));
      const describe = ({ source: _source, ...asset }, info) => ({
        ...asset,
        area: info?.Area || '',
        srs: info?.SourceReferenceSystem || '',
      });
      const outputName = (state.outputName || '').trim() || defaultName();
      state.resultId =
        layer()?.addResult(
          {
            grid: {
              originX: result.originX,
              originY: result.originY,
              width: result.width,
              height: result.height,
              res: result.res,
              epsg: result.epsg ?? 2056,
              values: result.values,
            },
            mixed,
            stats: result.stats,
            a: describe(a, infoA),
            b: describe(b, infoB),
            origin: [sourceAbout(inputOf(a).source), sourceAbout(inputOf(b).source)],
          },
          { name: outputName, opacity: 1 - state.transparency / 100 },
        ) ?? null;
      await dataManager.setEnabled(DSM_DIFF_LAYER_ID, true, { origin: 'user' });
      openLayerGroup(TEMP_GROUP_KEY);
      const { stats } = result;
      const metres = (value) =>
        `${value > 0 ? '+' : ''}${formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
      state.summary = [
        { label: t('Cell size'), value: `${formatNumber(res)} m · ${formatNumber(result.width)} × ${formatNumber(result.height)}` },
        { label: t('Area with data'), value: `${formatNumber(stats.area / 1e6, { maximumFractionDigits: 3 })} km²` },
        { label: t('Mean Δh'), value: metres(stats.mean) },
        { label: t('Standard deviation'), value: `${formatNumber(stats.std, { maximumFractionDigits: 2 })} m` },
        { label: 'Min / Max', value: `${metres(stats.min)} / ${metres(stats.max)}` },
        { label: t('Volume higher (DSM-1 > DSM-2)'), value: formatVolume(stats.volumeGain) },
        { label: t('Volume lower (DSM-1 < DSM-2)'), value: formatVolume(stats.volumeLoss) },
        { label: t('Net volume'), value: formatVolume(stats.volumeNet) },
      ];
      state.result = { a: describe(a, infoA), b: describe(b, infoB), res };
      state.exportName = outputName;
      // Der nächste Lauf bekommt wieder einen Vorschlag (oder einen eigenen Namen).
      state.outputName = '';
      state.stage = 'result';
      const coarser = res > native * 1.001;
      setMessage(
        srsA && srsB && srsA !== srsB
          ? t('Note: the two DSMs name different reference systems ({a} / {b}).', { a: srsA, b: srsB })
          : coarser
          ? t('Calculated with {res} m cells, coarser than the DSMs ({native} m). For volumes in full resolution choose a smaller extent, or use the zonal statistics with a reference layer.', { res: formatNumber(res), native: formatNumber(native) })
          : mixed
          ? t('"{name}" is listed below. Imported heights keep their own height reference (e.g. EGM96 or ellipsoid): a constant offset to LN02 is possible.', { name: outputName })
          : t('"{name}" is listed below and under Temporary layers in Data Layers.', { name: outputName }),
        (srsA && srsB && srsA !== srsB) || coarser ? 'warn' : 'ok',
      );
    } catch (error) {
      state.stage = 'options';
      setMessage(
        error?.name === 'AbortError'
          ? t('Cancelled.')
          : t('DSM difference failed: {detail}', { detail: error?.message || String(error) }),
        error?.name === 'AbortError' ? 'info' : 'error',
      );
    } finally {
      controller = null;
      state && (state.progress = 0);
      present();
    }
  }

  /** Export (muss synchron aus dem Klick beginnen: Ordnerdialog). */
  function exportResult() {
    const current = (state?.resultId && layer()?.getResultById?.(state.resultId)) || layer()?.getResult?.();
    if (!state || !current || state.stage === 'busy') return;
    const base = (state.exportName || 'DSM-DIFF').replace(/[^\w.-]+/g, '_');
    const folderPending = saver.canPickFolder ? saver.ensureFolder() : Promise.resolve(null);
    state.exportStatus = t('Writing …');
    state.exportStatusKind = 'info';
    present();
    void folderPending
      .then(async () => {
        const { grid } = current;
        const bytes = await dsmDiffTiff(current, { cog: state.exportFormat === 'cog' });
        const files = [{ name: `${base}.tif`, bytes, type: 'image/tiff' }];
        if (state.exportFormat === 'tiff')
          files.push({ name: `${base}.tfw`, bytes: worldFile(grid), type: 'text/plain' });
        return saver.writeFiles(files, { overwrite: state.overwrite });
      })
      .then((outcome) => {
        if (!state || !outcome) return;
        if (outcome.status === 'exists') {
          state.overwrite = true;
          state.exportStatus = t('{files} already exist in "{folder}". Click Save again to overwrite.', {
            files: outcome.names.join(', '),
            folder: outcome.folder,
          });
          state.exportStatusKind = 'warn';
        } else if (outcome.status === 'cancelled') {
          state.exportStatus = '';
        } else {
          state.overwrite = false;
          state.exportStatus =
            outcome.status === 'saved'
              ? t('Saved {count} files in "{folder}".', { count: outcome.names.length, folder: outcome.folder })
              : t('Downloaded {name}.', { name: outcome.names.join(', ') });
          state.exportStatusKind = 'ok';
        }
      })
      .catch((error) => {
        if (!state) return;
        state.exportStatus = t('Export failed: {detail}', { detail: error?.message || String(error) });
        state.exportStatusKind = 'error';
      })
      .finally(present);
  }

  /** Ein Ergebnis: sichtbar, Transparenz (%) oder Name ändern. */
  function setResult(id, patch = {}) {
    const next = {};
    if (typeof patch.visible === 'boolean') next.visible = patch.visible;
    if (patch.transparency !== undefined) next.opacity = 1 - Number(patch.transparency) / 100;
    if (typeof patch.name === 'string') next.name = patch.name;
    layer()?.updateResult?.(id, next);
    present();
  }

  function removeResult(id) {
    layer()?.removeResult?.(id);
    if (state?.resultId === id) {
      state.resultId = null;
      if (state.stage === 'result') state.stage = 'options';
    }
    present();
  }

  /** Zum Ergebnis fliegen (umschliessendes Rechteck). */
  function zoomToResult(id) {
    const entry = results().find((item) => item.id === id);
    if (!entry?.bbox) return;
    const [west, south, east, north] = entry.bbox;
    rememberAssetExtent([west, south, east, north]);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(west, south, east, north), duration: 1.2 });
  }

  function close() {
    controller?.abort();
    offMove?.();
    offMove2d?.();
    offMove = null;
    offMove2d = null;
    offIndex?.();
    offIndex = null;
    offImports?.();
    offImports = null;
    listedFrom = null;
    state = null;
    present();
  }

  const disconnect = connect({
    openDsmDiff: () => void open(),
    closeDsmDiff: close,
    setDsmDiff: update,
    computeDsmDiff: () => void compute(),
    cancelDsmDiff: () => controller?.abort(),
    exportDsmDiff: exportResult,
    setDsmDiffResult: setResult,
    removeDsmDiffResult: removeResult,
    zoomDsmDiffResult: zoomToResult,
    chooseDsmDiffFolder: () => {
      void saver.pickFolder().then(present, () => {});
    },
  });
  const offLocale = onLocaleChange(present);
  publish(null);

  return {
    open,
    close,
    getState: () => state,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      controller?.abort();
      offMove?.();
      offMove2d?.();
      offMove = null;
      offMove2d = null;
      offIndex?.();
      offIndex = null;
      offImports?.();
      offImports = null;
      offAreas?.();
      offResults?.();
      offResults = null;
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
