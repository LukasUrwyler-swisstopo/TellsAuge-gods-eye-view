import { admitSameSiteKeyless } from '../providers/common/same-site.js';

/**
 * @file "Projekt schliessen" beendet auch den lokalen Server, wenn ihn der
 * Launcher (main/main.py) gestartet hat; dieser beendet danach die
 * STAC-Brücke und sich selbst. Nur POST von der eigenen Seite, mit eigenem
 * Header (eine fremde Seite kann ihn ohne CORS-Freigabe nicht senden).
 * @module server/standalone/quit
 */

export const QUIT_PATH = '/tellsauge-quit';

export function createQuit({ launched = process.env.GEV_LAUNCHER === '1', exit = () => process.exit(0), delayMs = 300 } = {}) {
  return (req, res) => {
    const answer = (status) => {
      res.statusCode = status;
      res.setHeader('Cache-Control', 'no-store');
      res.end();
    };
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'POST' || req.headers['x-tells-auge'] !== 'quit') return answer(405);
    // Ohne Launcher (Entwicklung) läuft der Server weiter.
    if (!launched) return answer(409);
    answer(204);
    setTimeout(exit, delayMs);
  };
}

export function quitPlugin(options) {
  const middleware = createQuit(options);
  const use = (server) => {
    server.middlewares.use(QUIT_PATH, middleware);
  };
  return { name: 'gev-quit', configureServer: use, configurePreviewServer: use };
}
