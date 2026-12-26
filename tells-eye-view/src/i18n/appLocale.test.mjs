// Tell’s Auge: Sprachauswahl nur Deutsch/Englisch, Deutsch als Startsprache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOCALE_STORAGE_KEY,
  OFFERED_LOCALES,
  START_LOCALE,
  offeredLocale,
  resolveAppLocale,
} from './locale.js';

const storageWith = (value) => ({ getItem: (key) => (key === LOCALE_STORAGE_KEY ? value : null) });
const at = (search) => ({ location: { search } });

test('angeboten werden nur Deutsch und Englisch, Deutsch zuerst', () => {
  assert.deepEqual([...OFFERED_LOCALES], ['de', 'en']);
  assert.equal(START_LOCALE, 'de');
  assert.equal(offeredLocale('de-CH'), 'de');
  assert.equal(offeredLocale('EN-us'), 'en');
  assert.equal(offeredLocale('fr'), null);
  assert.equal(offeredLocale(undefined), null);
});

test('Startsprache: ?lang= → gespeicherte Wahl → Deutsch', () => {
  assert.equal(resolveAppLocale({ ...at(''), storage: storageWith(null) }), 'de');
  assert.equal(resolveAppLocale({ ...at(''), storage: storageWith('en') }), 'en');
  assert.equal(resolveAppLocale({ ...at('?lang=en'), storage: storageWith('de') }), 'en');
  assert.equal(resolveAppLocale({ ...at('?lang=de'), storage: storageWith('en') }), 'de');
});

test('andere Sprachen fallen auf Deutsch zurück (Link, alte gespeicherte Wahl)', () => {
  assert.equal(resolveAppLocale({ ...at('?lang=fr'), storage: storageWith(null) }), 'de');
  assert.equal(resolveAppLocale({ ...at(''), storage: storageWith('ja') }), 'de');
  assert.equal(resolveAppLocale({ ...at('?lang=ru'), storage: storageWith('en') }), 'en');
  assert.equal(resolveAppLocale({ location: null, storage: null }), 'de');
});

test('die App startet mit resolveAppLocale und listet nur die angebotenen Sprachen', () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.match(read('../standalone/application.js'), /const activeLocale = resolveAppLocale\(\);/);
  assert.match(read('../ui/views/panels/SettingsPanel.vue'), /OFFERED_LOCALES\.map\(/);
  assert.match(read('../ui/views/ProviderSettingsView.vue'), /:locales="OFFERED_LOCALES"/);
});
