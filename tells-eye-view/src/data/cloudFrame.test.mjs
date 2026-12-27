// Bezugssysteme von Punktwolken: WKT lesen, Lage und Höhe umrechnen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LV95_FRAME, cloudFrame, readWkt, stacEpsg } from './cloudFrame.js';
import { needsPrompt } from '../import/projectionPrompt.js';

const UTM = 'PROJCS["WGS 84 / UTM zone 32N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.25,AUTHORITY["EPSG","7030"]]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]],PROJECTION["Transverse_Mercator"],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","32632"]]';
const FEET = 'COMPD_CS["x",PROJCS["NAD83 / Texas",GEOGCS["NAD83",UNIT["degree",0.017]],UNIT["US survey foot",0.304800609601219],AUTHORITY["EPSG","2277"]],VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["x",2005],UNIT["US survey foot",0.304800609601219],AUTHORITY["EPSG","6360"]]]';
const WKT2 = 'PROJCRS["RGF93 v1 / Lambert-93",BASEGEOGCRS["RGF93 v1",ID["EPSG",4171]],CONVERSION["x",METHOD["y",ID["EPSG",9802]]],CS[Cartesian,2],AXIS["(E)",east,LENGTHUNIT["metre",1]],ID["EPSG",2154]]';

test('WKT: EPSG des projizierten Systems, Einheiten und Höhensystem', () => {
  assert.equal(readWkt(UTM).epsg, 32632);
  assert.deepEqual([readWkt(FEET).epsg, readWkt(FEET).heights], [2277, 'NAVD88 height (ftUS)']);
  assert.ok(Math.abs(readWkt(FEET).zUnit - 0.3048) < 1e-5);
  assert.deepEqual([readWkt(WKT2).epsg, readWkt(WKT2).unit], [2154, 1]);
  assert.equal(readWkt(null).epsg, null);
  assert.equal(stacEpsg({ 'proj:code': 'EPSG:2154' }), 2154);
  assert.equal(stacEpsg({ 'proj:epsg': 25832 }), 25832);
  assert.equal(stacEpsg({}), null);
});

test('Punktwolke in UTM: hin und zurück, Höhe über Meer mit Geoid', async () => {
  const frame = await cloudFrame({ wkt: UTM, centre: [500_000, 5_200_000] });
  const [lon, lat, h] = frame.toWgs84(500_000, 5_200_000, 1000);
  assert.ok(Math.abs(lon - 9) < 1e-9 && lat > 46.9 && lat < 47);
  assert.ok(h > 1040 && h < 1060, `Geoid in den Alpen rund 50 m: ${h}`);
  frame.fromWgs84(lon, lat, h).forEach((v, i) => assert.ok(Math.abs(v - [500_000, 5_200_000, 1000][i]) < 1e-3));
  assert.equal(frame.metric, true);
  assert.equal(await cloudFrame({ wkt: null, centre: [0, 0], fallbackEpsg: 2056 }), LV95_FRAME);
  assert.equal((await cloudFrame({ wkt: null, centre: [900_000, 5_900_000], fallbackEpsg: 3857 })).metric, false);
  await assert.rejects(cloudFrame({ wkt: null, centre: [0, 0] }), (error) => error.code === 'no-crs');
  await assert.rejects(cloudFrame({ wkt: 'GEOGCS["WGS 84",AUTHORITY["EPSG","4326"]]', centre: [8, 47], fallbackEpsg: 4326 }), (error) => error.code === 'geographic');
});

test('Projektionswechsel: Landessysteme anderer Länder ja, Schweiz und weltweite Systeme nein', () => {
  const jura = [5.98, 46.25, 6, 46.26];
  assert.equal(needsPrompt({ epsg: 2154, bbox: jura }), true);
  assert.equal(needsPrompt({ epsg: 2056, bbox: jura }), false);
  assert.equal(needsPrompt({ epsg: 32632, bbox: [7, 46, 8, 47] }), false, 'Sentinel-2 in der Schweiz');
  assert.equal(needsPrompt({ epsg: 32645, bbox: [86, 27, 87, 28] }), true);
  assert.equal(needsPrompt({ epsg: 3857, bbox: jura }), false);
});
