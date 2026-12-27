import test from 'node:test';
import assert from 'node:assert/strict';
import { maskImplausibleHeights } from './cogReader.js';
import { readFileSync } from 'node:fs';

test('Höhenraster blockweise: nicht deklarierte NoData-Werte sind keine Höhen', () => {
  const values = maskImplausibleHeights(new Float32Array([-3.4e38, 2100.5, -32767, 0]));
  assert.deepEqual([...values].map(Number.isNaN), [true, false, true, false]);
  // Die Höhenlinien und die Zonenstatistik lesen über `gridFromBand`: dort gilt dieselbe Regel.
  assert.match(readFileSync(new URL('../gisTools/rasterSources.js', import.meta.url), 'utf8'), /gridFromBand\(input[^;]*heights/);
});
