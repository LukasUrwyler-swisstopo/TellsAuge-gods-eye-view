import { formatNumber, t } from '../i18n/index.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { textBytes } from '../export/exportFormats.js';
import { cloudSources } from './pointCloudTools.js';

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

const LV95_WKT2 =
  'PROJCRS["CH1903+ / LV95",BASEGEOGCRS["CH1903+",DATUM["CH1903+",ELLIPSOID["Bessel 1841",6377397.155,299.1528128]]],CONVERSION["Swiss Oblique Mercator 1995",METHOD["Hotine Oblique Mercator (variant B)",ID["EPSG",9815]]],CS[Cartesian,2],ID["EPSG",2056]]';

/**
 * Ein VPC-Item (STAC 1.0, Erweiterungen pointcloud und projection) aus dem
 * Kopf einer COPC-Datei in LV95.
 * @param {{id: string, href: string, datetime?: string, header: {min: number[], max: number[], points: number}}} cloud
 */
export function vpcItem({ id, href, datetime, header }) {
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
      datetime: datetime || new Date().toISOString(),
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
  let controller = null;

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
        ...online.map((cloud) => ({ id: `cloud:${cloud.id}`, type: 'check', label: cloud.label, value: !state.off.has(cloud.id) })),
        { id: 'name', type: 'text', label: t('File name'), value: state.name, placeholder: 'punktwolken' },
      ],
      busy: Boolean(controller),
      progress: state.progress,
      message: state.loading ? { kind: 'info', text: t('Looking for point clouds in the map view …') } : !online.length ? { kind: 'warn', text: t('No point cloud with an address in this view. Move the map to a special flight or import a COPC online.') } : state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        { id: 'create', label: t('Create VPC'), icon: 'download', primary: true, disabled: Boolean(controller) || !online.some((cloud) => !state.off.has(cloud.id)) },
      ],
    });
  }

  async function refresh() {
    state.loading = true;
    present();
    const own = state;
    const clouds = await cloudSources(ctx);
    if (state !== own) return;
    // VPC mit LV95-Angaben (proj:epsg 2056): Punktwolken in anderen Systemen bleiben weg.
    state.clouds = clouds.filter((cloud) => cloud.frame.epsg === 2056);
    state.loading = false;
    present();
  }

  async function create() {
    const chosen = state.clouds.filter((cloud) => /^https?:/.test(cloud.href) && !state.off.has(cloud.id));
    if (!chosen.length) return;
    controller = new AbortController();
    const own = controller;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Reading the point cloud headers …') };
    present();
    try {
      const items = [];
      for (const [k, cloud] of chosen.entries()) {
        if (own.signal.aborted) return;
        const header = await readCopcHeader(cloud.href, ctx.fetchImpl);
        items.push(vpcItem({ id: cloud.label.replace(/[^\w.-]+/g, '_').slice(0, 80) || `cloud_${k + 1}`, href: cloud.href, header }));
        state.progress = (k + 1) / chosen.length;
        present();
      }
      const points = items.reduce((sum, item) => sum + item.properties['pc:count'], 0);
      state.rows = [
        { label: t('Point clouds'), value: formatNumber(items.length) },
        { label: t('Points'), value: formatNumber(points) },
        { label: t('Reference system'), value: 'LV95 (EPSG:2056) · LN02' },
      ];
      const base = (state.name.trim() || 'punktwolken').replace(/\.vpc$/i, '');
      // Wie jeder Export über das Pop-up "Export-Eigenschaften".
      ctx.requestExport({
        kind: 'files',
        title: t('Virtual point cloud'),
        baseName: base,
        bbox: null,
        files: async () => [{ name: `${base.replace(/[^\w.-]+/g, '_')}.vpc`, bytes: textBytes(vpcText(items)), type: 'application/json' }],
      });
      state.message = { kind: 'ok', text: t('VPC with {n} point clouds ready: choose the destination in the export pop-up.', { n: items.length }) };
    } catch (error) {
      state.message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      if (controller === own) controller = null;
      state.progress = null;
      present();
    }
  }

  return {
    id: 'vpc',
    refresh: () => (state && !controller ? refresh() : undefined),
    open() {
      state ||= { clouds: [], off: new Set(), name: '', progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      controller?.abort();
      controller = null;
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id.startsWith('cloud:')) {
        const cloudId = id.slice(6);
        if (value) state.off.delete(cloudId);
        else state.off.add(cloudId);
      } else if (id === 'name') state.name = String(value).slice(0, 120);
      present();
    },
    action(id) {
      if (id === 'create') void create();
      else if (id === 'close') this.close();
    },
    present,
  };
}
