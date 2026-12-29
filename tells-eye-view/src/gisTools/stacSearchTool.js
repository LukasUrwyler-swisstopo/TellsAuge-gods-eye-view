import { formatNumber, t } from '../i18n/index.js';
import { IMPORTED_LAYERS_ID, ImportError } from '../import/importedLayers.js';
import { vectorAssetFiles } from '../import/vectorAsset.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { infoText } from './collectionInfo.js';
import { createCoverage } from './stacCoverage.js';
import { expandQuery, rankFields } from './stacKeywords.js';
import {
  FORMATS, formatsOf, PROVIDER_GROUPS, STAC_PROVIDERS, collectionFits, hasFormat, THEMES, createAccessChecker, createPcSigner, fetchIndexProviders, isStaticCatalogUrl, isoDate, assetLabel, isVectorKind, layerAsset, layerAssets, searchItems, searchStaticItems, swissDate, urlKey,
} from './stacApi.js';
import { searchNearest, sortByDistance } from './stacNearest.js';
import { groupByTopic } from './stacTopics.js';
import { createPerimeter, itemTouches } from './stacPerimeter.js';
import { drawnAreas } from './rasterSources.js';

/**
 * @file Ribbon ▸ Suche ▸ STAC-Suche: Daten aus STAC-Katalogen weltweit
 * (Schweiz, Höhenmodelle, Orthofotos, Satelliten, dazu die öffentlichen
 * Kataloge des STAC Index oder eine eigene Adresse).
 *
 * Gelistet wird nur, was im Umkreis der Karte (etwa Grösse der Schweiz)
 * wirklich Daten hat (stacCoverage.js): zuerst filtern Stichwort und Thema die
 * Collections, daraus ergeben sich die Anbieter; "Alle Anbieter" zeigt die
 * Collections aller zusammen. Gesucht wird im Kartenausschnitt; ist dort
 * nichts, im Umkreis; mit einem gezeichneten Perimeter (stacPerimeter.js) nur
 * darin, nach dem Datenformat gefiltert; immer das Nächste zur Kartenmitte zuerst. Zeitraum: alles, ein Jahr oder
 * von–bis (13.03.2023).
 *
 * Je Item: hinzoomen, ein Asset als Layer zeigen (COG, COPC in LV95, Shapefile
 * im ZIP, GeoJSON, KML) oder herunterladen. Was sich nicht als Layer zeigen lässt, ist nicht gelistet. Antworten sind fremde Eingaben: Mengen und Texte sind begrenzt.
 * @module gisTools/stacSearchTool
 */

/** Wie oft der Kartenausschnitt bei offenem Werkzeug verglichen wird. */
const WATCH_MS = 1500;
const PRESENT_MS = 700;
/** So viele Seiten weiter suchen, wenn Format oder Perimeter alles einer Seite ausschliessen. */
const MAX_ROUNDS = 30;
/** Flugzeit beim Hinzoomen, danach leuchtet das Item auf. */
const FLY_MS = 1300;
const KIND_LABELS = Object.freeze({ shapefile: 'Shapefile', geojson: 'GeoJSON' });
/** Vorwahl, wenn sie zum Stichwort passt: die gebräuchlichen Produkte statt eines Zufallstreffers. */
const FAVOURITES = Object.freeze(['ch.swisstopo.swissalti3d', 'ch.swisstopo.swissimage-dop10', 'ch.swisstopo.swisssurface3d-raster', 'ch.swisstopo.swisssurface3d']);

/**
 * Collections der Anbieter nach Thema und Stichwort. Jedes Wort muss treffen
 * (Titel, Id, Beschreibung oder Name des Anbieters); trifft kein Eintrag alle
 * Wörter, genügt eines.
 * @param {{provider: object, collections: object[]}[]} groups
 * @returns {{provider: object, list: object[]}[]} beste zuerst
 */
export function filterCatalog(groups, { keyword = '', theme = 'all', format = 'all' } = {}) {
  const query = expandQuery(keyword);
  const scored = groups.map(({ provider, collections }) => ({
    provider,
    list: collections
      .filter((entry) => (theme === 'all' || entry.themes.includes(theme)) && collectionFits(entry, format))
      .map((entry) => ({ entry, rank: query.length ? rankFields({ ...entry, text: `${entry.text || ''} ${provider.title}` }, query) : 1 }))
      .filter(({ rank }) => rank > 0),
  }));
  const all = query.length * 10;
  const strict = query.length > 1 && scored.some(({ list }) => list.some(({ rank }) => rank >= all));
  return scored
    .map(({ provider, list }) => {
      const kept = list.filter(({ rank }) => !strict || rank >= all).sort((a, b) => b.rank - a.rank || a.entry.title.localeCompare(b.entry.title));
      return { provider, best: kept[0]?.rank ?? 0, list: kept.map(({ entry }) => entry) };
    })
    .filter(({ list }) => list.length)
    .sort((a, b) => (query.length ? b.best - a.best : 0));
}

/**
 * Zeitraum des Formulars als `{from, to}` für die Suche (ISO oder Jahr), oder
 * `{error}` mit einem Hinweis.
 */
export function periodOf({ period, year = '', from = '', to = '' }) {
  const isYear = (text) => /^(19|20)\d{2}$/.test(text);
  if (period === 'year') {
    const text = String(year).trim();
    return !text ? { from: '', to: '' } : isYear(text) ? { from: text, to: text } : { error: t('Enter a year such as 2023.') };
  }
  if (period !== 'range') return { from: '', to: '' };
  const day = (value, end) => {
    const text = String(value).trim();
    return !text ? '' : isYear(text) ? `${text}${end ? '-12-31' : '-01-01'}` : isoDate(text) || null;
  };
  const [a, b] = [day(from, false), day(to, true)];
  if (a === null || b === null) return { error: t('Please enter dates as 13.03.2023 or 2023.') };
  return a && b && a > b ? { error: t('"From" is later than "To".') } : { from: a, to: b };
}

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createStacSearchTool(ctx) {
  let state = null;
  let controller = null;
  let indexProviders = null;
  const signPc = createPcSigner((...args) => ctx.fetchImpl(...args));
  const access = createAccessChecker({ fetchImpl: (url, init) => ctx.fetchImpl(url, { signal: AbortSignal.timeout(15_000), ...init }) });
  const coverage = createCoverage({ fetchImpl: (...args) => ctx.fetchImpl(...args), access, storage: browserStorage(), onChange: () => presentSoon() });
  let watcher = null;
  let soon = null;
  let sketch = null;

  const custom = () => (state.customUrl ? { id: 'custom', group: 'index', title: state.customUrl.replace(/^https:\/\//, ''), url: state.customUrl, static: isStaticCatalogUrl(state.customUrl), access: 'free' } : null);
  const providers = () => [...STAC_PROVIDERS, ...(indexProviders || []), ...(custom() ? [custom()] : [])];
  /** Anbieter mit Treffern: nach Stichwort die besten zuerst, sonst nach Gruppe. */
  const matches = () => filterCatalog(providers().map((entry) => ({ provider: entry, collections: coverage.collectionsOf(entry) })), state);
  const keyOf = (entry, collection) => `${entry.id}|${collection.id}`;
  /** Gewählte Collection mit ihrem Anbieter. */
  function chosen() {
    for (const entry of providers()) {
      const collection = coverage.collectionsOf(entry).find((candidate) => keyOf(entry, candidate) === state.collection);
      if (collection) return { provider: entry, collection };
    }
    return null;
  }
  const visibleGroups = (groups) => (state.providerId === 'all' ? groups : groups.filter((group) => group.provider.id === state.providerId));

  /**
   * Eine Collection wählen, solange die Person keine gewählt hat (oder ihre
   * nicht mehr zur Auswahl steht): ohne Stichwort swissALTI3D, sonst die beste.
   */
  function pickCollection(groups) {
    const list = visibleGroups(groups).flatMap((group) => group.list.map((collection) => ({ key: keyOf(group.provider, collection), id: collection.id })));
    const listed = list.some((entry) => entry.key === state.collection);
    if (listed && !state.auto) return;
    if (!listed) state.auto = true;
    const preferred = state.keyword.trim() ? list.find((entry) => FAVOURITES.includes(entry.id)) : list.find((entry) => entry.id === FAVOURITES[0]);
    const next = (preferred ?? list[0])?.key ?? null;
    if (next !== state.collection) {
      setItems(null);
      state.assetKey = 'auto';
    }
    state.collection = next;
  }

  /**
   * Das Asset eines Items: das gewählte, sonst das passendste. Die Wahl stammt
   * vielleicht von einem anderen Item und fehlt hier.
   */
  const assetOf = (item) => (state.assetKey === 'auto' ? null : layerAsset(item.raw, state.assetKey, state.format)) ?? layerAsset(item.raw, null, state.format);

  function setItems(items, more = null) {
    state.items = items;
    state.more = more;
  }

  const yearsText = (years) => (!years ? '' : years[0] === years[1] ? `${years[0]}` : `${years[0] ?? '…'}–${years[1] ?? t('today')}`);
  const collectionLabel = (entry) => `${entry.title}${entry.years ? ` · ${yearsText(entry.years)}` : ''}`;

  /** Hinweis beim Überfahren: GSD, Koordinatensystem, Zeitraum, Herkunft … (collectionInfo.js). */
  const aboutCollection = (entry, provider) =>
    infoText(entry, { provider: provider.title, years: yearsText(entry.years), formats: Object.values(FORMATS).filter(({ kinds }) => kinds?.some((kind) => entry.kinds?.includes(kind))).map(({ label }) => t(label)) });

  function providerField(groups) {
    const count = groups.reduce((sum, group) => sum + group.list.length, 0);
    const { done, total } = coverage.progress;
    const option = ({ provider, list }, group) => ({ value: provider.id, label: `${provider.title} (${formatNumber(list.length)})`, hint: provider.index ? provider.themes : t(provider.themes || ''), group });
    const options = state.keyword.trim()
      ? groups.map((group) => option(group, t('Best matches for "{q}"', { q: state.keyword.trim() })))
      : Object.keys(PROVIDER_GROUPS).flatMap((key) => groups.filter(({ provider }) => (provider.group || 'index') === key).map((group) => option(group, t(PROVIDER_GROUPS[key]))));
    return {
      id: 'provider',
      type: 'select',
      label: t('Provider'),
      value: sketch ? '@draw' : state.area && state.providerId === 'all' ? '@area' : state.providerId,
      options: [
        { value: 'all', label: state.area ? t('All providers with data nearby (without perimeter)') : t('All providers with data nearby ({n})', { n: formatNumber(groups.length) }) },
        ...(state.area ? [{ value: '@area', label: t('In the drawn perimeter: all providers ({n})', { n: formatNumber(groups.length) }) }] : []),
        { value: '@draw', label: state.area ? t('Redraw perimeter …') : t('Draw perimeter …'), strong: true },
        ...options,
        ...(state.providerId === 'custom' && !options.some((entry) => entry.value === 'custom') ? [{ value: 'custom', label: t('Own address'), group: t('Own address') }] : []),
        ...(state.providerId === 'custom' ? [] : [{ value: '@own', label: t('Own STAC API or catalog.json (enter the address) …'), group: t('Own address') }]),
      ],
      hint: [
        state.area
          ? t('{collections} collections from {providers} providers have data in the drawn perimeter', { collections: formatNumber(count), providers: formatNumber(groups.length) })
          : t('{collections} collections from {providers} providers have data within about 350 × 220 km of the map', { collections: formatNumber(count), providers: formatNumber(groups.length) }),
        coverage.busy || !indexProviders ? t('still checking: {done} of {total} providers', { done: formatNumber(done), total: formatNumber(total) }) : '',
      ].filter(Boolean).join(' · '),
    };
  }

  function collectionField(groups) {
    const shown = visibleGroups(groups);
    const many = shown.length > 1;
    // Nach Sachthema, darin das Nächste zur Bildmitte zuerst (stacTopics.js).
    const center = ctx.area?.()?.wgs84 ?? state.area?.bbox ?? null;
    const topics = groupByTopic(shown.flatMap(({ provider, list }) => list.map((entry) => ({ provider, entry }))), center);
    const options = topics.flatMap(({ topic, list }) => list.map(({ provider, entry }) => ({ value: keyOf(provider, entry), label: `${collectionLabel(entry)}${many ? ` · ${provider.title}` : ''}`, hint: aboutCollection(entry, provider), group: t(topic.label) })));
    const busy = coverage.busy || !indexProviders;
    if (!options.length) options.push({ value: '', label: busy ? (state.area ? t('Looking for data in the perimeter …') : t('Looking for data nearby …')) : t('Nothing found') });
    return {
      id: 'collection',
      type: 'select',
      label: t('Collection'),
      value: state.collection ?? '',
      options,
      disabled: !shown.length,
      hint: shown.length || busy ? '' : state.area ? t('No data in the perimeter matches the keyword, theme and format: try another word or "All", or redraw the perimeter.') : state.keyword.trim() || state.theme !== 'all' || state.format !== 'all' ? t('No data nearby matches the keyword, theme and format: try another word or "All".') : t('No catalogue has data near this map view.'),
    };
  }

  function periodFields() {
    const date = (id, label) => ({ id, type: 'date', label, value: state[id], iso: isoDate(state[id]), placeholder: t('DD.MM.YYYY'), submit: 'search' });
    return [
      { id: 'period', type: 'segmented', label: t('Period'), value: state.period, options: [{ value: 'all', label: t('All') }, { value: 'year', label: t('Year') }, { value: 'range', label: t('From – to') }] },
      ...(state.period === 'year' ? [{ id: 'year', type: 'text', label: t('Year'), value: state.year, placeholder: '2023', submit: 'search' }] : []),
      ...(state.period === 'range' ? [date('from', t('From')), date('to', t('To'))] : []),
    ];
  }

  function present() {
    clearTimeout(soon);
    soon = null;
    if (!state) {
      ctx.publish('stac-search', { open: false, icon: 'travel_explore', startLabel: t('New STAC search') });
      return;
    }
    if (followArea()) return;
    const groups = matches();
    pickCollection(groups);
    const current = chosen();
    const keys = [...new Set((state.items || []).flatMap((item) => layerAssets(item.raw).filter((asset) => FORMATS[state.format].kinds?.includes(asset.kind) ?? true).map((asset) => asset.key)))].sort();
    const titleOf = (key) => {
      const asset = state.items.find((item) => item.raw?.assets?.[key])?.raw.assets[key];
      return assetLabel({ ...asset, key });
    };
    const { error } = periodOf(state);
    const typing = state.period === 'year' ? state.year.length < 4 : state.typing;
    ctx.publish('stac-search', {
      open: true,
      // Pop-up durchsichtig, solange der Perimeter gezeichnet wird (ToolWindow.vue).
      sketching: sketch ? { hint: t('Draw perimeter: click the vertices; double-click or Enter finishes, Esc cancels.'), cancel: 'cancelSketch' } : null,
      note: state.area ? t('Only data that touches the drawn perimeter is listed: crossing, overlapping or completely inside.') : t('Finds data from STAC catalogues worldwide. Only what has data near the map view is listed; move the map to search somewhere else.'),
      fields: [
        { id: 'keyword', type: 'text', label: t('Keyword'), value: state.keyword, placeholder: t('e.g. elevation model, orthophoto, Sentinel, glacier, Bern'), submit: 'search' },
        { id: 'theme', type: 'segmented', label: t('Theme'), value: state.theme, options: Object.entries(THEMES).map(([value, label]) => ({ value, label: t(label) })) },
        { id: 'format', type: 'segmented', label: t('Data format'), value: state.format, options: formatsOf(state.theme).map((value) => ({ value, label: t(FORMATS[value].label) })) },
        providerField(groups),
        ...(state.providerId === 'custom'
          ? [{ id: 'customUrl', type: 'text', label: t('Address'), value: state.customText, placeholder: 'https://…/stac/v1 · https://…/catalog.json', submit: 'loadCustom', hint: t('Paste the address of a STAC API (…/stac/v1) or of a static catalogue (…/catalog.json) and press Enter.') }]
          : []),
        collectionField(groups),
        ...periodFields(),
        ...(current?.collection.cloud ? [{ id: 'cloud', type: 'number', label: t('Max. cloud cover (%)'), value: state.maxCloud, min: 0, max: 100, step: 5 }] : []),
        ...(keys.length > 1 ? [{ id: 'assetKey', type: 'select', label: t('Asset for "As layer"'), value: keys.includes(state.assetKey) ? state.assetKey : 'auto', options: [{ value: 'auto', label: t('Automatic (visual, data …)') }, ...keys.map((key) => ({ value: key, label: titleOf(key) }))] }] : []),
      ],
      busy: Boolean(controller || sketch),
      progress: null,
      message: error && !typing ? { kind: 'warn', text: error } : state.message,
      actions: [
        { id: 'close', label: t('Close') },
        ...(state.more ? [{ id: 'more', label: t('Load more'), icon: 'expand_more', disabled: Boolean(controller) }] : []),
        { id: 'search', label: t('Search'), primary: true, icon: 'travel_explore', disabled: Boolean(controller) || !current || Boolean(error) },
      ],
      list: state.items
        ? {
            title: t('Items'),
            empty: state.area ? t('No items of this collection in the perimeter.') : t('No items of this collection nearby.'),
            items: state.items.map((item) => {
              const asset = assetOf(item);
              return {
                id: item.id,
                title: item.id,
                subtitle: [swissDate(item.date), item.cloud != null ? `☁ ${formatNumber(item.cloud, { maximumFractionDigits: 0 })} %` : '', KIND_LABELS[asset.kind] ?? `${assetLabel(asset)} · ${asset.kind.toUpperCase()}`, `${item.assets} ${t('assets')}`].filter(Boolean).join(' · '),
                click: 'zoom',
                hover: 'hover',
                buttons: [
                  { id: 'zoom', icon: 'zoom_in_map', label: t('Zoom to the item') },
                  { id: 'layer', icon: 'layers', label: t('Show as layer (Imported layers)') },
                  { id: 'download', icon: 'download', label: t('Download the asset') },
                ],
              };
            }),
          }
        : null,
    });
  }
  /** Während der Prüfung nicht bei jedem Treffer neu zeichnen. */
  function presentSoon() {
    if (state) soon ||= setTimeout(present, PRESENT_MS);
  }

  /** Collections ohne Angabe zu Format oder Thema an ihren Items ablesen; ohne Zeigbares fallen sie weg. */
  function learn() {
    void coverage.learnKinds(providers());
  }

  /** Umkreis prüfen: Schweizer und ausgewählte Anbieter zuerst, dann der STAC Index. */
  async function checkNearby() {
    const view = ctx.area?.()?.wgs84;
    if (!state || (!view && !state.area)) return;
    // Karte verschoben: Collections und Trefferliste nach der neuen Mitte ordnen.
    const place = view?.map((value) => value.toFixed(3)).join();
    if (place && place !== state.place) {
      if (state.place) presentSoon();
      state.place = place;
    }
    if (view && state.items?.length && !controller) {
      const sorted = sortByDistance(state.items, view);
      if (sorted.some((item, i) => item !== state.items[i])) {
        state.items = sorted;
        presentSoon();
      }
    }
    const before = coverage.perimeter;
    const running = coverage.update(view, providers(), state.area);
    learn();
    // Neuer Umkreis: alte Meldungen gelten nicht mehr; das Weitere meldet `onChange`.
    if (before && before !== coverage.perimeter) {
      state.message = null;
      presentSoon();
    }
    await running;
  }

  async function loadIndex() {
    if (indexProviders) return;
    try {
      indexProviders = await fetchIndexProviders({ fetchImpl: ctx.fetchImpl });
    } catch (error) {
      console.warn('[STAC] index failed:', error);
      indexProviders = [];
    }
    presentSoon();
    void checkNearby();
  }

  /** Eigene Adresse übernehmen (Enter oder kurz nach dem Tippen). */
  let customTimer = null;
  function useCustomUrl() {
    clearTimeout(customTimer);
    const value = state.customText.trim().replace(/\/$/, '');
    if (!/^https:\/\/\S+$/.test(value) || value === state.customUrl) return;
    const listed = [...STAC_PROVIDERS, ...(indexProviders || [])].find((entry) => urlKey(entry.url) === urlKey(value));
    if (listed) state.providerId = listed.id;
    else state.customUrl = value;
    state.auto = true;
    state.message = null;
    present();
    void checkNearby();
  }

  /** Was gelistet wird: nur als Layer Zeigbares im gewählten Datenformat, dann der Perimeter. */
  function keeper() {
    const { format, area } = state;
    state.hidden = 0;
    return (item) => {
      const shown = hasFormat(item.raw, format);
      if (!shown) state.hidden += 1;
      return shown && (!area || itemTouches(area, item.raw));
    };
  }

  /** Items einer STAC-API nach `keep`; schliesst es eine Antwort ganz aus, geht die Suche weiter. */
  async function searchKept(query, keep) {
    let found = await searchItems(query);
    let items = found.items.filter(keep);
    for (let round = 1; !items.length && found.next && round < MAX_ROUNDS; round += 1) {
      found = await searchItems({ ...query, start: found.next });
      items = found.items.filter(keep);
    }
    return { ...found, items };
  }

  /** Eine Suche: gezeichneter Perimeter oder Kartenausschnitt, sonst Umkreis, sonst Umkreis ohne Zeitraum. */
  async function run(current, { from, to }, signal) {
    const view = ctx.area()?.wgs84;
    const maxCloud = current.collection.cloud && state.maxCloud < 100 ? state.maxCloud : null;
    const { area } = state;
    const keep = keeper();
    const find = async (bbox, period) => {
      const common = { bbox, ...period, maxCloud, fetchImpl: ctx.fetchImpl, signal };
      if (current.provider.static) {
        const found = await searchStaticItems({ href: current.collection.id, ...common });
        return { ...found, items: found.items.filter(keep) };
      }
      return searchKept({ api: current.provider.url, collection: current.collection.id, ...common }, keep);
    };
    // Nach der Nähe zur Kartenmitte (Vorgabe von Lukas, 2026-12-27).
    const near = (period, within) => searchNearest((bbox) => find(bbox, period), { view, within, refine: !current.provider.static });
    if (area) {
      const inside = async (period) => {
        const found = await searchNearest((bbox) => find(bbox, period), { view: area.bbox, refine: !current.provider.static });
        return { ...found, items: sortByDistance(found.items, view ?? area.bbox) };
      };
      const hits = await inside({ from, to });
      if (hits.items.length || !(from || to)) return { ...hits, where: 'area' };
      return { ...(await inside({ from: '', to: '' })), where: 'any-time' };
    }
    const inView = await near({ from, to });
    if (inView.items.length) return { ...inView, where: 'view' };
    const nearby = await near({ from, to }, coverage.perimeter);
    if (nearby.items.length || !(from || to)) return { ...nearby, where: 'nearby' };
    return { ...(await near({ from: '', to: '' }, coverage.perimeter)), where: 'any-time' };
  }

  function resultMessage({ items, more, partial, where }) {
    const n = formatNumber(items.length);
    if (!items.length) {
      if (state.hidden) return { kind: 'warn', text: t('The items here have no file that can be shown as a layer; they are not listed.') };
      const cloud = state.maxCloud < 100 ? ` ${t('Raise the cloud cover limit to see more.')}` : '';
      return { kind: 'warn', text: `${partial ? (state.area ? t('Only part of this static catalogue could be searched; nothing was found in the perimeter.') : t('Only part of this static catalogue could be searched; nothing was found nearby.')) : state.area ? t('No items of this collection in the perimeter.') : t('No items of this collection nearby.')}${cloud}` };
    }
    if (where === 'any-time') {
      const dates = items.map((item) => item.date).filter(Boolean).sort();
      return { kind: 'warn', text: (state.area ? t('Nothing in this period. Available in the perimeter: {from} to {to}.', { from: swissDate(dates[0] ?? ''), to: swissDate(dates.at(-1) ?? '') }) : t('Nothing in this period. Available nearby: {from} to {to}.', { from: swissDate(dates[0] ?? ''), to: swissDate(dates.at(-1) ?? '') })) };
    }
    if (where === 'nearby') return { kind: 'info', text: t('Nothing in the map view itself; {n} items nearby, closest first.', { n }) };
    if (more) return { kind: 'info', text: state.more ? t('The first {n} items; "Load more" shows further ones.', { n }) : t('The first {n} items; zoom in for fewer.', { n }) };
    return { kind: 'ok', text: t('{n} items', { n }) };
  }

  async function search({ more = false } = {}) {
    const current = chosen();
    const period = periodOf(state);
    if (!current || period.error || !(state.area || ctx.area()?.wgs84) || !coverage.perimeter) return;
    controller?.abort();
    controller = new AbortController();
    const own = controller;
    const before = more ? state.items : null;
    const start = more ? state.more : null;
    state.message = { kind: 'info', text: t('Searching …') };
    if (!more) setItems(null);
    present();
    try {
      if (more) {
        const keep = keeper();
        const result = await searchKept({ api: current.provider.url, collection: current.collection.id, bbox: coverage.perimeter, start, maxCloud: state.maxCloud < 100 ? state.maxCloud : null, fetchImpl: ctx.fetchImpl, signal: own.signal }, keep);
        if (controller !== own || !state) return;
        const ids = new Set(before.map((item) => item.id));
        setItems(sortByDistance([...before, ...result.items.filter((item) => !ids.has(item.id))], ctx.area()?.wgs84 ?? coverage.perimeter), result.next);
        state.message = { kind: 'ok', text: t('{n} items', { n: formatNumber(state.items.length) }) };
      } else {
        const result = await run(current, period, own.signal);
        if (controller !== own || !state) return;
        setItems(result.items, result.next ?? null);
        state.message = resultMessage(result);
      }
    } catch (error) {
      if (state && error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      if (controller === own) {
        controller = null;
        present();
      }
    }
  }

  /** Signierer des Anbieters für ein Item (nur Planetary Computer), sonst null. */
  const signerFor = (item) => (chosen()?.provider.sign === 'pc' ? signPc(item.collection || chosen().collection.id) : null);

  async function showAsLayer(item) {
    const module = ctx.dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module;
    const asset = assetOf(item);
    if (!module?.importUrl || !asset) return;
    if (isVectorKind(asset.kind)) return showVector(item, asset);
    // Original eines ganzen Flugs (publicCopies.js): einmal laden, dann nur noch hinzoomen.
    const loaded = asset.original && module.list?.().find((entry) => entry.url === asset.href);
    if (loaded) {
      await ctx.dataManager.setEnabled(IMPORTED_LAYERS_ID, true, { origin: 'user' });
      module.updateImport?.(loaded.id, { visible: true });
      if (item.bbox) ctx.flyToBbox(item.bbox);
      state.message = { kind: 'ok', text: t('"{name}" is listed under Imported layers in Data Layers.', { name: loaded.name }) };
      return present();
    }
    const name = asset.original ?? `${item.id}${asset.key && asset.key !== 'data' ? ` · ${assetLabel(asset)}` : ''}`;
    // Anbieter und Collection jetzt merken: die Wahl kann sich während des Ladens ändern.
    const origin = chosen();
    state.message = { kind: 'info', text: t('Loading "{name}" …', { name }) };
    present();
    try {
      const result = await module.importUrl({ url: asset.href, name, kind: asset.kind, sign: signerFor(item), date: item.raw?.properties || null, stac: origin && { ...origin, item: item.raw, asset } });
      await ctx.dataManager.setEnabled(IMPORTED_LAYERS_ID, true, { origin: 'user' });
      openLayerGroup('group:Imported layers');
      if (asset.original && item.bbox) ctx.flyToBbox(item.bbox);
      else module.flyTo?.(result.id);
      const text = t('"{name}" is listed under Imported layers in Data Layers.', { name });
      state.message = result.zoom ? { kind: 'warn', text: `${text} ${t('The file has no overview levels: it is visible only when zoomed in.')}` } : { kind: 'ok', text };
    } catch (error) {
      state.message = { kind: 'error', text: error instanceof ImportError ? error.message : error?.message || String(error) };
      // Kein Zugriff (CORS, 401/403): diese Collection nicht mehr listen.
      const current = chosen();
      const unusable = /CORS|\b40[13]\b/.test(state.message.text);
      if (unusable && current && !current.provider.static) {
        access.set(`col:${urlKey(current.provider.url)}|${current.collection.id}`, false);
        coverage.drop(current.provider, current.collection.id);
        state.message.text += ` ${t('This collection is no longer listed.')}`;
      }
    }
    present();
  }

  /** Vektordaten: über den Datei-Import, mit Attributen, Symbologie und Editieren. */
  async function showVector(item, asset) {
    const say = (kind, text) => {
      if (!state) return;
      state.message = { kind, text };
      present();
    };
    say('info', t('Loading "{name}" …', { name: item.id }));
    try {
      const { files, clipped } = await vectorAssetFiles({ asset, item: item.raw, name: item.id, view: ctx.area?.()?.wgs84 ?? null, sign: signerFor(item), fetchImpl: ctx.fetchImpl });
      const outcomes = (await ctx.importFiles?.(files)) ?? [];
      const landed = outcomes.filter((entry) => entry.ok);
      const failed = outcomes.find((entry) => !entry.ok);
      if (!landed.length) throw new Error(failed?.error || t('Import is not available.'));
      const text = [
        t('"{name}" is listed under Imported layers in Data Layers.', { name: landed.map((entry) => entry.name.replace(/\.\w+$/, '')).join(', ') }),
        clipped ? t('Large dataset: {shown} of {total} objects loaded, those in the map view.', { shown: formatNumber(clipped.shown), total: formatNumber(clipped.total) }) : '',
        failed ? `${failed.name}: ${failed.error}` : '',
      ];
      say(clipped || failed ? 'warn' : 'ok', text.filter(Boolean).join(' '));
    } catch (error) {
      say('error', error?.message || String(error));
    }
  }

  async function download(item) {
    const asset = assetOf(item);
    if (!asset) return;
    try {
      const sign = signerFor(item);
      const href = sign ? (await sign(asset.href)).url : asset.href;
      globalThis.open?.(href, '_blank', 'noopener');
    } catch (error) {
      state.message = { kind: 'error', text: error?.message || String(error) };
      present();
    }
  }

  /** Den Such-Perimeter setzen (`null`: wieder der Umkreis der Karte) und neu prüfen; `id`: seine Zeichnung im Contents Pane. */
  function setArea(area, id = null) {
    controller?.abort();
    controller = null;
    state.area = area;
    state.areaId = id;
    state.areaRing = id ? drawnRing(id) : null;
    state.providerId = state.providerId === 'custom' ? 'custom' : 'all';
    state.message = null;
    setItems(null);
    ctx.showPerimeter?.(area);
    void checkNearby();
    present();
  }

  const drawnRing = (id) => String(drawnAreas(ctx.annotations?.list?.() ?? [], undefined, (lon, lat) => [lon, lat]).find((entry) => entry.id === id)?.ring ?? '');
  /** Die Zeichnung des Perimeters wurde umgeformt oder gelöscht: die Suche folgt. */
  function followArea() {
    if (!state?.areaId) return false;
    const ring = drawnRing(state.areaId);
    if (ring === state.areaRing) return false;
    const area = drawnAreas(ctx.annotations.list(), undefined, (lon, lat) => [lon, lat]).find((entry) => entry.id === state.areaId);
    // GeoJSON-Ringe wiederholen den ersten Punkt am Schluss.
    setArea(area ? createPerimeter(area.ring.filter((point, i, ring) => !i || i < ring.length - 1 || String(point) !== String(ring[0])), { name: area.name }) : null, area ? state.areaId : null);
    return true;
  }

  /** Den gezeichneten Perimeter benennen lassen und als Zeichnung ablegen (clipAreas.js), dann suchen. */
  async function nameArea(area) {
    present();
    const id = (await ctx.annotations?.store?.(area.ring)) ?? null;
    if (state) setArea(area, id);
  }

  /** "Perimeter zeichnen …": auf dem Globus oder in der 2D-Karte (ctx.sketchArea). */
  function drawArea() {
    if (sketch) return;
    // Die Auswahl hält sonst die Tastatur: Enter und Esc gehören dem Zeichnen.
    globalThis.document?.activeElement?.blur?.();
    ctx.showPerimeter?.(null);
    sketch = ctx.sketchArea?.({
      onDone: (points) => {
        sketch = null;
        if (!state) return;
        const area = createPerimeter(points, { name: t('STAC search perimeter') });
        if (area) return void nameArea(area);
        ctx.showPerimeter?.(state.area);
        state.message = { kind: 'warn', text: t('The perimeter needs at least three different vertices.') };
        present();
      },
      onCancel: () => {
        sketch = null;
        if (!state) return;
        ctx.showPerimeter?.(state.area);
        present();
      },
    }) ?? null;
    if (!sketch) ctx.showPerimeter?.(state.area);
    present();
  }

  return {
    id: 'stac-search',
    open() {
      state ||= { providerId: 'all', customText: '', customUrl: '', area: null, areaId: null, areaRing: null, theme: 'all', format: 'all', collection: null, auto: true, keyword: '', period: 'all', year: '', from: '', to: '', maxCloud: 100, assetKey: 'auto', items: null, more: null, message: null };
      present();
      void loadIndex();
      void checkNearby();
      // Die Karte bewegt sich (Globus oder 2D): der Umkreis folgt.
      clearInterval(watcher);
      watcher = setInterval(() => void checkNearby(), WATCH_MS);
    },
    close() {
      controller?.abort();
      controller = null;
      clearTimeout(customTimer);
      clearInterval(watcher);
      coverage.stop();
      state = null;
      sketch?.cancel();
      sketch = null;
      ctx.showPerimeter?.(null);
      present();
    },
    /** Der gezeichnete Perimeter als KML (nur intern), oder null. */
    get perimeterKml() {
      return state?.area?.kml ?? null;
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id === 'provider') {
        if (value === '@draw') return drawArea();
        if (value === 'all' && state.area) {
          state.providerId = 'all';
          return setArea(null);
        }
        state.providerId = value === '@own' ? 'custom' : value === '@area' ? 'all' : value;
        state.auto = true;
        state.message = null;
      } else if (id === 'collection') {
        // Die Assets heissen in jeder Collection anders.
        if (value !== state.collection) state.assetKey = 'auto';
        state.collection = value;
        state.auto = false;
        state.message = null;
        setItems(null);
      } else if (id === 'customUrl') {
        state.customText = String(value).slice(0, 500);
        clearTimeout(customTimer);
        customTimer = setTimeout(() => state && useCustomUrl(), 900);
        return;
      } else if (id === 'theme' || id === 'keyword' || id === 'format') {
        const before = state.format;
        state[id] = String(value).slice(0, 80);
        // Das Thema gibt die möglichen Formate vor; ein Thema mit nur einem wählt es.
        if (id === 'theme') {
          const formats = formatsOf(value);
          if (formats.length === 1) state.format = formats[0];
          else if (state.fixedFormat || !formats.includes(state.format)) state.format = 'all';
          state.fixedFormat = formats.length === 1;
        }
        if (state.format !== before) {
          state.assetKey = 'auto';
          setItems(null);
        }
        learn();
        // Der gewählte Anbieter passt nicht mehr: wieder alle.
        if (state.providerId !== 'custom' && !matches().some((group) => group.provider.id === state.providerId)) state.providerId = 'all';
        state.message = null;
      } else if (id === 'period') state.period = value;
      else if (id === 'year') state.year = String(value).trim().slice(0, 4);
      else if (id === 'from' || id === 'to') {
        // Beim Tippen unverändert lassen, sonst springt der Text.
        state[id] = String(value).slice(0, 12);
        state.typing = true;
      } else if (id === 'from:done' || id === 'to:done') {
        state[id.slice(0, -5)] = swissDate(isoDate(value) || String(value).trim().slice(0, 12));
        state.typing = false;
      }
      else if (id === 'cloud') state.maxCloud = Math.max(0, Math.min(100, Number(value) || 0));
      else if (id === 'assetKey') state.assetKey = value;
      present();
    },
    action(id, payload) {
      if (!state) return;
      if (id === 'search') void search();
      else if (id === 'more') void search({ more: true });
      else if (id === 'loadCustom') useCustomUrl();
      else if (id === 'cancelSketch') sketch?.cancel();
      else if (id === 'close') this.close();
      else {
        const item = state.items?.find((entry) => entry.id === payload);
        // Zeiger über dem Namen: die Bounding Box leuchtet in der Karte kurz auf.
        if (id === 'hover') ctx.flashBox?.(item?.bbox ?? null);
        if (!item) return;
        if (id === 'zoom' && item.bbox) {
          ctx.flyToBbox(item.bbox);
          ctx.flashBox?.(item.bbox, { delay: FLY_MS });
        }
        else if (id === 'layer') void showAsLayer(item);
        else if (id === 'download') void download(item);
      }
    },
    present,
  };
}
