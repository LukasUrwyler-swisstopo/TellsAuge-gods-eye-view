/**
 * Browser-free style vocabulary shared by views, share links and the UI.
 * Styles the app no longer offers, by the name share links used: a view,
 * link, scene or shot that names one opens on Normal instead of keeping
 * whatever style was already showing.
 */
export const RETIRED_STYLES = Object.freeze(['snow']);

/**
 * Die Stile, die Tell’s Auge zeigt: nur "Normal". CRT, NVG, FLIR, Anime
 * und Noir sind aus der Bedienung entfernt (keine Knöpfe, Tasten oder
 * Sprachbefehle). Ihre Shader und Link-Codes bleiben (Upstream-Kern); nennt
 * ein Link, eine Szene oder das Layout Cyber einen davon, bleibt der Globus
 * auf "Normal" (`VisualSettings.setStyle`). Der Cockpit-Sichtmodus ist
 * davon nicht betroffen.
 */
export const OFFERED_STYLES = Object.freeze(['normal']);
