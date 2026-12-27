import { formatNumber, t } from '../i18n/index.js';
import { crsFor, crsSync, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { toolArea } from './rasterSources.js';

/**
 * @file Erweiterte Einstellungen der Werkzeuge, wie die "Environments" in
 * ArcGIS Pro: Verarbeitungsausdehnung, Rechensystem, Resampling,
 * Fangraster und gültiger Wertebereich. Sie stehen im Pop-up des Werkzeugs
 * (ui/views/panels/ToolWindow.vue, Felder mit `advanced`); im Pane bleiben
 * die häufigen Angaben.
 * @module gisTools/environment
 */

export const defaultEnvironment = () => ({ extent: '', epsg: '', resampling: 'bilinear', snap: 'auto', validMin: '', validMax: '' });

/** Eine Zahl aus einem Textfeld (Komma oder Punkt), leer = null. */
export function numberOrNull(value) {
  const text = String(value ?? '').trim().replace(/['’\s]/g, '').replace(',', '.');
  return text === '' || !Number.isFinite(Number(text)) ? null : Number(text);
}

/** Ein erweitertes Feld: nur im Pop-up; `changed` meldet das Pane. */
export const advanced = (field, standard, section = 'parameter') => ({ ...field, advanced: true, section, changed: field.value !== standard });

/**
 * @param {object} env aus `defaultEnvironment`
 * @param {{use: string[], sources?: object[]}} options `use`: welche Einstellungen das Werkzeug kennt
 */
export function environmentFields(env, { use, sources = [] }) {
  const base = defaultEnvironment();
  const fields = {
    extent: { type: 'text', lazy: true, label: t('Processing extent (E min, N min, E max, N max; empty = as chosen above)'), placeholder: '2600000, 1140000, 2610000, 1150000', hint: t('In the calculation system (LV95 in Switzerland).') },
    epsg: { type: 'text', lazy: true, label: t('Calculation system (EPSG code; empty = LV95, outside Switzerland UTM)'), placeholder: '2056' },
    resampling: { type: 'segmented', label: t('Resampling'), options: [{ value: 'bilinear', label: t('Bilinear') }, { value: 'nearest', label: t('Nearest neighbour') }], hint: t('Applies when the cells of input and output do not coincide.') },
    snap: { type: 'select', label: t('Snap raster'), options: [{ value: 'auto', label: t('Automatic (input grid)') }, { value: 'origin', label: t('Multiples of the cell size') }, ...sources.map((source) => ({ value: source.id, label: source.label }))] },
    validMin: { type: 'text', lazy: true, label: t('Lowest valid value (empty = none)'), placeholder: '–' },
    validMax: { type: 'text', lazy: true, label: t('Highest valid value (empty = none)'), placeholder: '–', hint: t('Cells outside this range count as NoData.') },
  };
  return use.map((id) => advanced({ id: `env:${id}`, value: env[id], ...fields[id] }, base[id], 'environment'));
}

/** Ein Feld `env:…` übernehmen; false, wenn es keines ist. */
export function setEnvironment(env, id, value) {
  const key = id.startsWith('env:') ? id.slice(4) : null;
  if (!key || !(key in env)) return false;
  env[key] = typeof env[key] === 'boolean' ? Boolean(value) : String(value).slice(0, 120);
  return true;
}

/** Vier Koordinaten aus einem Text, oder null; wirft bei Unsinn. */
export function parseExtent(text) {
  const clean = String(text ?? '').trim();
  if (!clean) return null;
  const parts = clean.replace(/['’]/g, '').split(/[,;\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[0] >= parts[2] || parts[1] >= parts[3]) throw new Error(t('Processing extent: four numbers in the order E min, N min, E max, N max.'));
  return parts;
}

/** Gültiger Wertebereich [min, max], oder null. */
export function validRange(env) {
  const [min, max] = [numberOrNull(env.validMin), numberOrNull(env.validMax)];
  return min === null && max === null ? null : [min ?? -Infinity, max ?? Infinity];
}

/** Zellecke des gewählten Fangrasters im Rechensystem, oder null (automatisch). */
async function snapAnchor(ctx, env, sources, work) {
  if (env.snap === 'auto') return null;
  const source = sources.find((entry) => entry.id === env.snap);
  if (!source) return env.snap === 'origin' ? [0, 0] : null;
  const [raster, epsg] = source.kind === 'grid' ? [source.grid, source.grid.epsg || 2056] : source.kind === 'asset' ? [await ctx.getCog(source.asset.href), 2056] : [source.source.cog, source.source.crs.epsg];
  if (epsg !== work.epsg) throw new Error(t('Snap raster: it is in EPSG:{a}, the calculation in EPSG:{b}.', { a: epsg, b: work.epsg }));
  return [raster.originX, raster.originY];
}

/**
 * Das Gebiet eines Laufs mit den erweiterten Einstellungen: wie `toolArea`,
 * dazu `resampling`, `anchor`, `valid` und `maskRing` (rasterSources.js). Ein
 * gewähltes Polygon schneidet immer zu (clipAreas.js).
 */
export async function environmentArea(ctx, areaId, env, { sources = [], full = null } = {}) {
  let work = null;
  const code = String(env.epsg).trim().replace(/^EPSG:/i, '');
  if (code) {
    work = await crsFor(Number(code), { fetchImpl: ctx.fetchImpl }).catch(() => null);
    if (!work) throw new Error(t('Unknown coordinate system EPSG:{code}.', { code }));
    if (work.geographic || work.epsg === 3857) throw new Error(t('Calculation system: choose a projected system in metres (LV95, UTM …).'));
  }
  const extent = parseExtent(env.extent);
  let area;
  if (extent) {
    // Ohne Code: LV95, wenn die Zahlen danach aussehen, sonst das System des Ausschnitts.
    const system = work ?? (extent[0] > 2_000_000 && extent[0] < 3_000_000 && extent[1] > 1_000_000 && extent[1] < 1_400_000 ? crsSync(2056) : workCrsFor(ctx.area()?.wgs84));
    const drawn = toolArea(ctx, areaId, { work: system });
    area = { work: system, bbox: extent, ring: drawn?.ring ?? null, wgs84: transformBox(extent, system, crsSync(4326)), name: drawn?.name };
  } else area = full && areaId === 'full' && !work ? { ...full } : toolArea(ctx, areaId, { work });
  if (!area?.bbox) return null;
  return { ...area, resampling: env.resampling, anchor: await snapAnchor(ctx, env, sources, area.work), valid: validRange(env), maskRing: area.ring ?? null };
}

/** Die geänderten Umgebungseinstellungen für die Kennzahlen und Metadaten. */
export function environmentText(env) {
  const base = defaultEnvironment();
  const parts = [];
  if (env.extent.trim()) parts.push(`${t('Extent')} ${env.extent.trim()}`);
  if (env.epsg.trim()) parts.push(`EPSG:${env.epsg.trim().replace(/^EPSG:/i, '')}`);
  if (env.resampling !== base.resampling) parts.push(t('Nearest neighbour'));
  if (env.snap !== base.snap) parts.push(t('Snap raster'));
  const valid = validRange(env);
  if (valid) parts.push(`${t('valid')} ${valid.map((v) => (Number.isFinite(v) ? formatNumber(v) : '–')).join(' … ')}`);
  return parts.join(' · ');
}
