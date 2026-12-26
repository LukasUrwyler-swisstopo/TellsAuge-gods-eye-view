import http from 'node:http';

/**
 * @file Vite-Middleware `/stac-bridge/*` → lokale STAC-Brücke (TellsAuge/stac/stac_bridge.py).
 *
 * main/main.py startet die Brücke und gibt Port und Token über die Umgebung
 * (GEV_STAC_BRIDGE_PORT, GEV_STAC_BRIDGE_TOKEN). Der Token wird erst hier, auf
 * dem Server, angehängt; der Browser kennt ihn nicht. Anfragen ohne den Header
 * `X-GEV-Request: 1` oder von fremder Herkunft werden abgewiesen (eine fremde
 * Webseite bräuchte dafür einen CORS-Preflight).
 * @module server/standalone/stacBridge
 */

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function reply(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** Gleiche Herkunft wie der Dev-Server (oder keine Origin, z.B. GET). */
export function sameOrigin(headers) {
  const origin = headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

/**
 * @param {{env?: NodeJS.ProcessEnv, request?: typeof http.request}} [options]
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => void}
 */
export function createStacBridgeMiddleware({ env = process.env, request = http.request } = {}) {
  return (req, res) => {
    const port = Number(env.GEV_STAC_BRIDGE_PORT);
    if (!Number.isInteger(port) || port <= 0) {
      reply(res, 503, {
        ok: false,
        error: 'bridge-not-running',
        hint: 'Die STAC-Brücke läuft nicht. Tell’s Auge über die Verknüpfung „Tell’s Auge“ (bat/TellsAuge.bat, main/main.py) starten.',
      });
      return;
    }
    if (req.headers['x-gev-request'] !== '1' || !sameOrigin(req.headers)) {
      reply(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    if (!['GET', 'POST'].includes(req.method)) {
      reply(res, 405, { ok: false, error: 'method' });
      return;
    }
    const length = Number(req.headers['content-length'] || 0);
    if (length > MAX_BODY_BYTES) {
      reply(res, 413, { ok: false, error: 'too-large' });
      return;
    }
    const headers = {
      host: `127.0.0.1:${port}`,
      'x-gev-request': '1',
      'x-gev-bridge-token': env.GEV_STAC_BRIDGE_TOKEN || '',
      accept: 'application/json',
    };
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
    if (req.headers.origin) headers.origin = req.headers.origin;
    const upstream = request(
      { host: '127.0.0.1', port, method: req.method, path: req.url || '/', headers },
      (answer) => {
        res.writeHead(answer.statusCode || 502, {
          'Content-Type': answer.headers['content-type'] || 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        answer.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      reply(res, 502, {
        ok: false,
        error: 'bridge-unreachable',
        hint: `STAC-Brücke auf Port ${port} antwortet nicht (${error.code || error.message}).`,
      });
    });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  };
}

/** Vite-Plugin: hängt die Middleware unter `/stac-bridge` ein. */
export function stacBridgePlugin(options) {
  const middleware = createStacBridgeMiddleware(options);
  return {
    name: 'gev-stac-bridge',
    configureServer(server) {
      server.middlewares.use('/stac-bridge', middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/stac-bridge', middleware);
    },
  };
}
