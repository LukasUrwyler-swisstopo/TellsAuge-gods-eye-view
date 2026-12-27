import { describeError } from './standalone/errors.js';
import { t } from './i18n/index.js';
import { installExternalWindows } from './app/externalWindows.js';
import { playLoaderIntro } from './app/loaderIntro.js';
import { showLoaderStacCount } from './app/loaderStacCount.js';
import { startWithStartView } from './app/startupPose.js';
import { applyAppearance, readStoredSettings } from './settings/appSettings.js';

// Links nach aussen: eigenes Browserfenster statt Tab (die App läuft im Vollbild).
installExternalWindows();

// Ladeanzeige mit Intro: Tell-ASCII-Art → Weltkugel → Schweiz → Aletschgletscher
// → Startansicht (app/loaderIntro.js). Im Titelfeld steht, wie viele STAC-Items
// die Brücke gerade lädt. Einstellungen ▸ Allgemein kann das Intro abschalten
// (dann bleibt die Tell-Art, bis die Startansicht geladen ist).
const stored = readStoredSettings();
applyAppearance(stored.appearance);
const intro = playLoaderIntro(document.getElementById('loading-screen'), { enabled: stored.intro });
if (intro.enabled) startWithStartView();
showLoaderStacCount({ element: document.querySelector('#loading-screen .loader-count-stac') });

function showStartError(error) {
  console.error("God's Eye View initialization failed:", error);
  const loaderStatus = document.querySelector('#loading-screen .loader-status');
  if (!loaderStatus) return;
  loaderStatus.textContent = t('Error: {message}', { message: describeError(error) });
  loaderStatus.style.color = '#ff4444';
}

/** Die laufende Anwendung; `null`, bis ihr Code geladen ist. */
export let application = null;

// Erst jetzt die Anwendung (mit Cesium mehrere MB): So läuft das Intro schon,
// während sie lädt, und das Tell-Bild steht nicht länger als vorgesehen. Kein
// `await` auf oberster Ebene: Das Build-Ziel (ES2020) kennt es nicht.
import('./standalone/application.js')
  .then(({ createStandaloneApplication }) => {
    // The Vite boundary exposes only undefined, null, or a validated URL.
    const photonSetting = import.meta.env.PHOTON_URL;
    application = createStandaloneApplication({
      googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
      cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
      geospatial:
        photonSetting === undefined ? {} : { endpoints: { photon: photonSetting } },
      allowQaRegistration: import.meta.env.DEV,
    });
    return application.start();
  })
  .catch(showStartError);
