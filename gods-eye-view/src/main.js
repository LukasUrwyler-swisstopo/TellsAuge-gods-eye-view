import { createStandaloneApplication } from './standalone/application.js';
import { describeError } from './standalone/errors.js';
import { t } from './i18n/index.js';
import { playLoaderIntro } from './app/loaderIntro.js';
import { showLoaderStacCount } from './app/loaderStacCount.js';
import { readStoredSettings } from './settings/appSettings.js';

// Ladeanzeige: Matrix-Regen, der sich zur Tell-ASCII-Art aufschichtet
// (app/loaderIntro.js); sie bleibt, bis die Startansicht geladen ist. Im
// Titelfeld steht, wie viele STAC-Items die Brücke gerade lädt. Einstellungen
// ▸ Allgemein kann das Intro abschalten (dann gleich die Tell-Art).
playLoaderIntro(document.getElementById('loading-screen'), { enabled: readStoredSettings().intro });
showLoaderStacCount({ element: document.querySelector('#loading-screen .loader-count-stac') });

// The Vite boundary exposes only undefined, null, or a validated URL.
const photonSetting = import.meta.env.PHOTON_URL;

const application = createStandaloneApplication({
  googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
  cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
  geospatial:
    photonSetting === undefined ? {} : { endpoints: { photon: photonSetting } },
  allowQaRegistration: import.meta.env.DEV,
});

application.start().catch((error) => {
  console.error("God's Eye View initialization failed:", error);
  const loaderStatus = document.querySelector('#loading-screen .loader-status');
  loaderStatus.textContent = t('Error: {message}', {
    message: describeError(error),
  });
  loaderStatus.style.color = '#ff4444';
});

export { application };
