import { TRANSIT_FEED_REGISTRY } from '../../data/transitFeeds.js';

/**
 * @file Data-Info für ein ÖV-Fahrzeug: Betreiber, Lizenz und der
 * GTFS-Realtime-Feed, aus dem die App seine Position liest.
 * @module layers/transit/describe
 */

const FEED_BY_ID = new Map(TRANSIT_FEED_REGISTRY.map((feed) => [feed.id, feed]));
const isWeb = (url) => typeof url === 'string' && /^https?:\/\//.test(url);

/**
 * @param {object} state Zustand des Layers (`_vehicles`).
 * @param {string} pickedId Kennung des angeklickten Fahrzeugs.
 * @returns {object|null} `{ name, rows, links }`, oder null.
 */
export function describeTransitVehicle(state, pickedId) {
  const entry = state?._vehicles?.get?.(pickedId);
  if (!entry) return null;
  const feed = FEED_BY_ID.get(entry.feedId);
  const record = entry.record || {};
  const rows = [
    ['Vehicle', record.label || record.vehicleId || record.id],
    ['Route', record.routeShortName || record.routeId],
    ['Operator', feed?.operator || feed?.name],
    ['Region', feed?.region],
    ['License', feed?.license],
  ].filter(([, value]) => value !== null && value !== undefined && value !== '');
  const links = [];
  if (isWeb(feed?.url)) links.push({ label: `GTFS-RT: ${feed.name || feed.id}`, href: feed.url });
  if (isWeb(feed?.sourceUrl)) links.push({ label: feed.attribution || feed.sourceUrl, href: feed.sourceUrl });
  if (isWeb(feed?.licenseUrl)) links.push({ label: feed.license || feed.licenseUrl, href: feed.licenseUrl });
  return { name: feed ? `${feed.name || feed.id}` : String(pickedId), rows, links };
}
