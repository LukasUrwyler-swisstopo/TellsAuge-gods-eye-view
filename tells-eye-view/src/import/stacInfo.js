import { formatDate, formatNumber, t } from '../i18n/index.js';
import { stacCollectionBrowserUrl, stacItemBrowserUrl } from '../probe/probeModel.js';

/**
 * @file Data-Info für Layer aus der STAC-Suche: Anbieter, Collection, Item,
 * Asset, Sensor, Lizenz und die Links (STAC Browser, JSON, Datei, Vorschau).
 * Die Angaben des Items kommen aus der Suche mit, jene der Collection
 * (Beschreibung, Lizenz) werden beim ersten Klick nachgeladen. Alles sind
 * fremde Eingaben: gekürzt, ohne HTML, Links nur http(s).
 * @module import/stacInfo
 */
const STAC_BROWSER = 'https://radiantearth.github.io/stac-browser/#/external/';
const TIMEOUT_MS = 8000;
const DAY = Object.freeze({ day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });

/** Text ohne HTML und Markdown-Zeichen, gekürzt. */
export function plainText(value, limit = 320) {
  const text = String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? `${text.slice(0, limit).replace(/\s+\S*$/, '')} …` : text;
}
const webUrl = (value) => {
  try {
    const url = new URL(String(value));
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
const linkOf = (doc, rel) => webUrl((Array.isArray(doc?.links) ? doc.links : []).find((link) => link?.rel === rel)?.href);
const list = (value) => (Array.isArray(value) ? value : value ? [value] : []).map((entry) => plainText(entry, 60)).filter(Boolean).slice(0, 8);

/** Adresse eines STAC-Dokuments im STAC Browser. */
export const browserUrl = (href) => (webUrl(href) ? `${STAC_BROWSER}${webUrl(href).replace(/^https?:\/\//, '')}` : null);

/**
 * Was von einem Suchtreffer für Data-Info bleibt.
 * @param {{provider: object, collection: object, item: object, asset: object}} found
 *   `item`: das rohe STAC-Item, `asset`: `{key, href}`
 */
export function stacContext({ provider, collection, item, asset }) {
  const raw = item?.assets?.[asset?.key] ?? {};
  const isStatic = Boolean(provider?.static || collection?.static);
  const base = String(provider?.url || '').replace(/\/$/, '');
  const collectionId = String(item?.collection || (isStatic ? '' : collection?.id) || '');
  const preview = Object.values(item?.assets ?? {}).find((entry) => entry?.roles?.includes?.('thumbnail') || entry?.roles?.includes?.('overview') && /png|jpe?g/.test(entry.type || ''));
  return {
    provider: { id: provider?.id ?? '', title: provider?.title ?? '', url: webUrl(provider?.url), needsKey: Boolean(provider?.sign) },
    collection: { id: collectionId, title: collection?.title || collectionId },
    collectionUrl: linkOf(item, 'collection') ?? (isStatic ? webUrl(collection?.id) : webUrl(`${base}/collections/${encodeURIComponent(collectionId)}`)),
    itemId: String(item?.id ?? ''),
    itemUrl: linkOf(item, 'self') ?? (isStatic ? null : webUrl(`${base}/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(item?.id ?? '')}`)),
    properties: item?.properties ?? {},
    assetCount: Object.keys(item?.assets ?? {}).length,
    asset: { ...raw, key: asset?.key ?? '', href: webUrl(asset?.href) },
    preview: webUrl(preview?.href),
  };
}

/** Ein gespeicherter Kontext (Projektdatei): fremde Eingabe, Links nur http(s). */
export function savedContext(saved) {
  if (!saved?.provider || !saved.collection || !saved.asset) return null;
  return {
    ...saved,
    provider: { ...saved.provider, url: webUrl(saved.provider.url) },
    collectionUrl: webUrl(saved.collectionUrl),
    itemUrl: webUrl(saved.itemUrl),
    properties: saved.properties ?? {},
    asset: { ...saved.asset, href: webUrl(saved.asset.href) },
    preview: webUrl(saved.preview),
  };
}

const collections = new Map();
/** Beschreibung, Lizenz und Hersteller der Collection, einmal je Sitzung; null, wenn nicht erreichbar. */
export function collectionDetails(url, fetchImpl) {
  if (!url) return Promise.resolve(null);
  if (!collections.has(url))
    collections.set(
      url,
      Promise.resolve(fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }))
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => {
          collections.delete(url);
          return null;
        }),
    );
  return collections.get(url);
}

/** Zeilen für Data-Info; ohne Angabe keine Zeile. */
export function stacRows(stac, doc = null) {
  const p = stac.properties;
  const day = (value) => (Number.isFinite(Date.parse(value ?? '')) ? formatDate(Date.parse(value), DAY) : '');
  const number = (value, unit, digits = 2) => (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? `${formatNumber(Number(value), { maximumFractionDigits: digits })}${unit}` : '');
  const bands = list((stac.asset['eo:bands'] ?? stac.asset.bands ?? []).map?.((band) => [band?.name, band?.common_name && band.common_name !== band.name ? `(${band.common_name})` : ''].filter(Boolean).join(' ')));
  const makers = (Array.isArray(doc?.providers) ? doc.providers : []).filter((entry) => !entry?.roles || entry.roles.some((role) => role === 'producer' || role === 'licensor'));
  const license = doc?.license ?? p.license;
  const gsd = stac.asset['raster:bands']?.[0]?.spatial_resolution ?? stac.asset.gsd ?? stac.asset['eo:gsd'] ?? p.gsd ?? p['eo:gsd'];
  const rows = [
    [t('Provider'), stac.provider.title],
    [t('Collection'), plainText(doc?.title || stac.collection.title, 160)],
    [t('STAC item'), stac.itemId],
    [t('Asset'), [stac.asset.key, plainText(stac.asset.title, 100)].filter((text, i, all) => text && all.indexOf(text) === i).join(' · ')],
    [t('About the asset'), plainText(stac.asset.description)],
    [t('Bands'), bands.join(', ')],
    [t('Unit'), plainText(stac.asset['raster:bands']?.[0]?.unit ?? stac.asset.unit, 40)],
    [t('Ground resolution'), number(gsd, ' m')],
    [t('Satellite / sensor'), [...list(p.platform), ...list(p.instruments)].join(' · ')],
    [t('Cloud cover'), number(p['eo:cloud_cover'], ' %', 1)],
    [t('Processing level'), plainText(p['processing:level'], 40)],
    [t('Published / updated'), [day(p.created ?? p.published), day(p.updated)].filter((text, i, all) => text && all.indexOf(text) === i).join(' / ')],
    [t('Producer'), list(makers.map((entry) => entry?.name)).join(', ')],
    [t('Licence'), license === 'proprietary' || license === 'various' || license === 'other' ? linkOf(doc, 'license') ? t('own terms of the provider (see link)') : t('own terms of the provider (see the collection)') : plainText(license, 80)],
  ];
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }));
}

/** Beschreibung der Collection als Absatz unter den Zeilen. */
export const stacNote = (doc) => plainText(doc?.description, 500);

/** Herkunft und Rechte für die Metadaten eines Exports (export/layerMetadata.js). */
export function stacAbout(stac, doc = null) {
  const makers = (Array.isArray(doc?.providers) ? doc.providers : []).filter((entry) => !entry?.roles || entry.roles.some((role) => role === 'producer' || role === 'licensor'));
  const swisstopo = stac.provider.id === 'swisstopo';
  const licence = plainText(doc?.license ?? stac.properties.license, 80);
  const terms = linkOf(doc, 'license');
  const own = /^(proprietary|various|other|)$/.test(licence);
  const collection = plainText(doc?.title || stac.collection.title, 160);
  return {
    abstract: plainText(doc?.description, 500),
    source: [stac.provider.title, collection, stac.itemId, stac.asset.key].filter(Boolean).join(' · '),
    organisations: makers.length ? list(makers.map((entry) => entry?.name)) : swisstopo ? ['swisstopo'] : [stac.provider.title],
    licences: [swisstopo && own ? t('OGD swisstopo: free use with attribution') : own ? [t('own terms of the provider (see the collection)'), terms].filter(Boolean).join(': ') : licence].filter(Boolean),
    keywords: list(doc?.keywords),
    links: stacLinks(stac, doc).map(({ label, href }) => ({ name: label, url: href })),
  };
}

/** Links für Data-Info: Item und Collection im STAC Browser, JSON, Datei, Vorschau, Lizenz. */
export function stacLinks(stac, doc = null) {
  const swisstopo = stac.provider.id === 'swisstopo';
  const links = [
    [t('STAC Browser: item'), swisstopo ? stacItemBrowserUrl(stac.collection.id, stac.itemId) : browserUrl(stac.itemUrl)],
    [t('STAC Browser: collection'), swisstopo ? stacCollectionBrowserUrl(stac.collection.id) : browserUrl(stac.collectionUrl)],
    [t('STAC API: item (JSON)'), stac.itemUrl],
    // Signierte Dateien (Planetary Computer) öffnen sich ohne Schlüssel nicht.
    [t('File'), stac.provider.needsKey ? null : stac.asset.href],
    [t('Preview image'), stac.preview],
    [t('Licence'), linkOf(doc, 'license')],
    [t('Documentation'), linkOf(doc, 'about') ?? linkOf(doc, 'describedby')],
  ];
  return links.filter(([, href]) => href).map(([label, href]) => ({ label, href }));
}
