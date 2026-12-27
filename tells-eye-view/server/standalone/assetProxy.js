import https from 'node:https';
import { admitSameSiteKeyless } from '../providers/common/same-site.js';

/**
 * @file Vite-Middleware `/stac-asset/<Kürzel>/<Pfad>` → öffentliche STAC-Dateien
 * von Servern, die dem Browser das Lesen nicht erlauben (kein CORS). Nur die
 * unten genannten Server, nur Lesen (GET/HEAD), mit Teilabrufen (`Range`);
 * Weiterleitungen werden nicht verfolgt, Cookies und Herkunft nicht mitgeschickt.
 * Die Gegenseite im Browser: src/gisTools/publicCopies.js (`readableUrl`).
 * @module server/standalone/assetProxy
 */

/** Kürzel → Server. Swiss Data Cube: öffentlicher S3-Speicher der Universität Genf. */
export const ASSET_HOSTS = Object.freeze({ sdc: 'sdc-storage.unepgrid.s3.unige.ch' });

const TIMEOUT_MS = 60_000;
const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

function refuse(res, status, error) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error }));
}

/** @param {{request?: typeof https.request}} [options] */
export function createAssetProxy({ request = https.request } = {}) {
  return (req, res) => {
    if (admitSameSiteKeyless(req, res)) return;
    if (!['GET', 'HEAD'].includes(req.method)) return refuse(res, 405, 'method');
    const match = /^\/([a-z]+)(\/[^?#]+)$/.exec(req.url || '');
    const host = match && Object.hasOwn(ASSET_HOSTS, match[1]) ? ASSET_HOSTS[match[1]] : null;
    if (!host) return refuse(res, 404, 'unknown-host');
    const headers = { host, accept: '*/*' };
    if (/^bytes=[\d,\- ]+$/.test(req.headers.range || '')) headers.range = req.headers.range;
    const upstream = request({ host, port: 443, method: req.method, path: match[2], headers }, (answer) => {
      const status = answer.statusCode || 502;
      // Eine Weiterleitung heisst hier: nicht öffentlich (Anmeldeseite).
      if (status >= 300 && status < 400) {
        answer.resume();
        return refuse(res, 404, 'not-public');
      }
      res.statusCode = status;
      for (const name of PASS_HEADERS) if (answer.headers[name]) res.setHeader(name, answer.headers[name]);
      answer.on('error', () => res.destroy());
      answer.pipe(res);
    });
    upstream.setTimeout(TIMEOUT_MS, () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => (res.headersSent ? res.destroy() : refuse(res, 502, 'unreachable')));
    // Kachel nicht mehr gebraucht: auch den Abruf beim Anbieter beenden.
    res.on('close', () => upstream.destroy());
    upstream.end();
  };
}

/** Vite-Plugin: hängt die Middleware unter `/stac-asset` ein. */
export function assetProxyPlugin(options) {
  const middleware = createAssetProxy(options);
  const use = (server) => {
    server.middlewares.use('/stac-asset', middleware);
  };
  return { name: 'gev-stac-asset', configureServer: use, configurePreviewServer: use };
}
