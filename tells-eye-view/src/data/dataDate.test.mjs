// Datum der Daten für Data-Info: STAC, GeoTIFF, Name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dataDateFrom, dateFromName, formatDataDate, tiffDateTime } from './dataDate.js';

test('Datum der Daten: STAC vor GeoTIFF vor Name', () => {
  const stac = dataDateFrom({ stac: { datetime: '2009-07-20T10:09:54Z' }, tiff: '2020:01:01 00:00:00', name: 'x_2019.tif' });
  assert.equal(stac.origin, 'stac');
  assert.equal(stac.time, true);
  assert.match(formatDataDate(stac), /2009.*10:09 UTC$/);
  const range = dataDateFrom({ stac: { datetime: null, start_datetime: '2019-01-01T00:00:00Z', end_datetime: '2021-12-31T00:00:00Z' } });
  assert.ok(range.end && formatDataDate(range).includes('–'));
  assert.equal(dataDateFrom({ tiff: '2014:11:02 00:00:00' }).origin, 'tiff');
  assert.equal(tiffDateTime('2014:11:02 13:05:00'), '2014-11-02T13:05:00.000Z');
  assert.equal(dataDateFrom({}), null);
});

test('Datum aus dem Namen: swisstopo-Ids, Tage, Jahre; nicht der EPSG-Code', () => {
  assert.equal(dateFromName('2024-06-04t101559 · ch.swisstopo.swisseo_s2-sr_v100_mosaic').start, '2024-06-04T10:15:59.000Z');
  assert.equal(dateFromName('kry-2025-09-06t12150000').start, '2025-09-06T12:15:00.000Z');
  assert.equal(dateFromName('dop_20230815_rgb.tif').start, '2023-08-15T00:00:00.000Z');
  assert.equal(dateFromName('swissalti3d_2019_2643-1140_0.5_2056_5728.tif').year, true);
  assert.equal(new Date(dateFromName('swissalti3d_2019_2643-1140_0.5_2056_5728.tif').start).getUTCFullYear(), 2019);
  assert.equal(dateFromName('lubis-luftbilder_infrarot_000-162-448_2056.tif'), null, '2056 = LV95, kein Jahr');
});
