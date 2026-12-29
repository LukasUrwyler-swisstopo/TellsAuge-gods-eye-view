import * as Cesium from 'cesium';

/**
 * @file Das Web-Mercator-Kachelschema der eigenen Bildlayer, eines für alle:
 * Auf 3D-Kacheln (Google 3D) legt Cesium je Projektions-Objekt eigene
 * Texturkoordinaten an. Mit einem Schema je Layer gehen ab etwa zwölf Layern
 * die Vertex-Attribute aus, und das Zeichnen bricht ab.
 * @module data/webMercatorScheme
 */
export const WEB_MERCATOR = new Cesium.WebMercatorTilingScheme();
