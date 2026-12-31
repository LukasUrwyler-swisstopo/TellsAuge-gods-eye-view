import { formatNumber, t } from '../i18n/index.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { textBytes } from '../export/exportFormats.js';
import { cloudSources } from './pointCloudTools.js';
import { createRunner, runJob } from './rasterTools.js';

/**
 * @file Ribbon ▸ Punktwolken ▸ Virtuelle Punktwolke (VPC): alle gewählten
 * COPC-Punktwolken im Kartenausschnitt (Spezialbefliegungen, Online-Importe)
 * als eine `.vpc`-Datei. Eine VPC ist eine STAC-ItemCollection, je Datei ein
 * Item mit Umriss (WGS 84), Ausdehnung und Punktzahl im eigenen System
 * (LV95) und dem Link auf die COPC-Datei; QGIS ≥ 3.32 öffnet sie als einen
 * Layer, PDAL wrench rechnet auf allen Dateien. Lokale Dateien haben keine
 * Adresse und fehlen deshalb.
 * Quelle: PDAL wrench, "Virtual Point Clouds (VPC)", github.com/PDAL/wrench (vpc-spec.md).
 * @module gisTools/vpcTool
 */

/** EPSG:2056 als WKT 2 (ISO 19162), vollständig wie von GDAL 3 ausgegeben. */
const LV95_WKT2 =
  'PROJCRS["CH1903+ / LV95",BASEGEOGCRS["CH1903+",DATUM["CH1903+",ELLIPSOID["Bessel 1841",6377397.155,299.1528128,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],ID["EPSG",4150]],CONVERSION["Swiss Oblique Mercator 1995",METHOD["Hotine Oblique Mercator (variant B)",ID["EPSG",9815]],PARAMETER["Latitude of projection centre",46.9524055555556,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8811]],PARAMETER["Longitude of projection centre",7.43958333333333,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8812]],PARAMETER["Azimuth at projection centre",90,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8813]],PARAMETER["Angle from Rectified to Skew Grid",90,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8814]],PARAMETER["Scale factor at projection centre",1,SCALEUNIT["unity",1],ID["EPSG",8815]],PARAMETER["Easting at projection centre",2600000,LENGTHUNIT["metre",1],ID["EPSG",8816]],PARAMETER["Northing at projection centre",1200000,LENGTHUNIT["metre",1],ID["EPSG",8817]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["metre",1]],ID["EPSG",2056]]';

/**
 * Zeitangaben eines Items (STAC 1.0): Tag der Befliegung; bei einem Zeitraum sein Beginn mit
 * `start_datetime` und `end_datetime`. Ohne bekanntes Datum das heutige, weil PDAL wrench ein
 * `datetime` verlangt.
 */
function itemDates(dataDate) {
  const iso = (value) => {
    const date = new Date(value ?? Number.NaN);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  };
  const start = iso(dataDate?.start);
  if (!start) return { datetime: new Date().toISOString() };
  const end = dataDate.year ? `${start.slice(0, 4)}-12-31T23:59:59.000Z` : iso(dataDate.end);
  return { datetime: start, ...(end && end > start ? { start_datetime: start, end_datetime: end } : {}) };
}

/**
 * Ein VPC-Item (STAC 1.0, Erweiterungen pointcloud und projection) aus dem
 * Kopf einer COPC-Datei in LV95.
 * @param {{id: string, href: string, dataDate?: {start: string, end?: string, year?: boolean}, header: {min: number[], max: number[], points: number}}} cloud
 */
export function vpcItem({ id, href, dataDate = null, header }) {
  const [x0, y0, z0] = header.min;
  const [x1, y1, z1] = header.max;
  const ringLv95 = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  const ring = ringLv95.map(([e, n]) => lv95ToWgs84(e, n).slice(0, 2).map((v) => Number(v.toFixed(8))));
  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  return {
    type: 'Feature',
    stac_version: '1.0.0',
    stac_extensions: ['https://stac-extensions.github.io/pointcloud/v1.0.0/schema.json', 'https://stac-extensions.github.io/projection/v1.1.0/schema.json'],
    id,
    geometry: { type: 'Polygon', coordinates: [ring] },
    bbox: [Math.min(...lons), Math.min(...lats), z0, Math.max(...lons), Math.max(...lats), z1],
    properties: {
      ...itemDates(dataDate),
      'pc:count': header.points,
      'pc:encoding': '?',
      'pc:schemas': [],
      'pc:type': 'lidar',
      'proj:epsg': 2056,
      'proj:wkt2': LV95_WKT2,
      'proj:bbox': [x0, y0, z0, x1, y1, z1],
      'proj:geometry': { type: 'Polygon', coordinates: [ringLv95] },
    },
    links: [],
    assets: { data: { href, roles: ['data'] } },
  };
}

/** Die VPC (STAC-ItemCollection) als Text. */
export const vpcText = (items) => `${JSON.stringify({ type: 'FeatureCollection', features: items }, null, 1)}\n`;

export function createVpcTool(ctx) {
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.publish('vpc', { open: false, icon: 'stacks', startLabel: t('New virtual point cloud') });
      return;
    }
    const online = state.clouds.filter((cloud) => /^https?:/.test(cloud.href));
    ctx.publish('vpc', {
      open: true,
      note: t('All chosen point clouds (COPC) of the map view as one virtual point cloud (.vpc, STAC ItemCollection): QGIS opens it as one layer, PDAL wrench processes all files. Local files have no address and are left out.'),
      fields: [
        ...(online.length
          ? [{ id: 'clouds', type: 'checks', label: t('Point clouds'), buttons: online.length > 1 ? [{ id: 'all', label: t('All') }, { id: 'none', label: t('None') }] : [], options: online.map((cloud) => ({ value: cloud.id, label: cloud.label, checked: !state.off.has(cloud.id) })) }]
          : []),
        { id: 'name', type: 'text', label: t('File name'), value: state.name, placeholder: 'punktwolken' },
      ],
      busy: runner.busy,
      progress: state.progress,
      message: state.loading && !online.length ? { kind: 'info', text: t('Looking for point clouds in the map view …') } : !online.length ? { kind: 'warn', text: t('No point cloud with an address in this view. Move the map to a special flight or import a COPC online.') } : state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'create', label: t('Create VPC'), icon: 'download', primary: true, disabled: runner.busy || !online.some((cloud) => !state.off.has(cloud.id)) },
      ],
    });
  }

  async function refresh() {
    const job = state;
    const token = (job.cloudsToken = {});
    job.loading = true;
    present();
    const clouds = await cloudSources(ctx);
    if (state !== job || job.cloudsToken !== token) return;
    // VPC mit LV95-Angaben (proj:epsg 2056): Punktwolken in anderen Systemen bleiben weg.
    job.clouds = clouds.filter((cloud) => cloud.frame.epsg === 2056);
    job.loading = false;
    present();
  }

  async function create() {
    const job = state;
    const chosen = job.clouds.filter((cloud) => /^https?:/.test(cloud.href) && !job.off.has(cloud.id));
    if (!chosen.length) return;
    await runJob(runner, present, job, async (signal) => {
      const items = [];
      const ids = new Set();
      for (const [k, cloud] of chosen.entries()) {
        const header = await readCopcHeader(cloud.href, ctx.fetchImpl);
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        // Die Id eines Items ist in der Sammlung eindeutig (STAC).
        const base = cloud.label.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'cloud';
        const id = ids.has(base) ? `${base}_${k + 1}` : base;
        ids.add(id);
        items.push(vpcItem({ id, href: cloud.href, dataDate: cloud.dataDate, header }));
        job.progress = (k + 1) / chosen.length;
        present();
      }
      const points = items.reduce((sum, item) => sum + item.properties['pc:count'], 0);
      job.rows = [
        { label: t('Point clouds'), value: formatNumber(items.length) },
        { label: t('Points'), value: formatNumber(points) },
        { label: t('Reference system'), value: 'LV95 (EPSG:2056) · LN02' },
      ];
      const base = (job.name.trim() || 'punktwolken').replace(/\.vpc$/i, '');
      // Wie jeder Export über das Pop-up "Export-Eigenschaften".
      ctx.requestExport({
        kind: 'files',
        title: t('Virtual point cloud'),
        baseName: base,
        bbox: null,
        files: async () => [{ name: `${base.replace(/[^\w.-]+/g, '_')}.vpc`, bytes: textBytes(vpcText(items)), type: 'application/json' }],
      });
      job.message = { kind: 'ok', text: t('VPC with {n} point clouds ready: choose the destination in the export pop-up.', { n: items.length }) };
    }, t('Reading the point cloud headers …'));
  }

  return {
    id: 'vpc',
    refresh: () => (state && !runner.busy ? refresh() : undefined),
    open() {
      state ||= { clouds: [], off: new Set(), name: '', progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      runner.cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id === 'clouds') {
        if (value.on) state.off.delete(value.id);
        else state.off.add(value.id);
      } else if (id === 'name') state.name = String(value).slice(0, 120);
      present();
    },
    action(id) {
      if (id === 'create') void create();
      else if (id === 'cancel') runner.cancel(state);
      else if (state && (id === 'all' || id === 'none')) {
        state.off = new Set(id === 'none' ? state.clouds.map((cloud) => cloud.id) : []);
        present();
      }
      else if (id === 'close') this.close();
    },
    present,
  };
}
