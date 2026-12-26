import { SPECIAL_FLIGHT_LAYERS } from './model.js';
import { createSpecialFlightPointCloudLayer } from './pointCloudLayer.js';
import { createSpecialFlightRasterLayer } from './rasterLayer.js';

export * from './model.js';
export { createSpecialFlightPointCloudLayer } from './pointCloudLayer.js';
export { createSpecialFlightRasterLayer } from './rasterLayer.js';
export { sharedSpecialFlightIndex } from './flightIndex.js';

/**
 * Die Ebenen der Spezialbefliegungen in Panel-Reihenfolge: je Auftrag
 * (GLAMOS, Rapid Mapping) DSM-Hillshade, DSM-Raster, DSM-PointCloud und DOP; Rapid Mapping
 * zusätzlich DSM-DIFF und Quick-DOP.
 */
export function createSpecialFlightLayers(options) {
  return SPECIAL_FLIGHT_LAYERS.map((descriptor) =>
    descriptor.product === 'pointcloud'
      ? createSpecialFlightPointCloudLayer(descriptor, options)
      : createSpecialFlightRasterLayer(descriptor, options),
  );
}
