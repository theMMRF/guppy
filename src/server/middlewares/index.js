import buildAuthMiddleware from './authMiddleware';
import buildTierAccessMiddleware from './tierAccessMiddleware';
import buildPerIndexTierAccessMiddleware from './perIndexTierAccessMiddleware';
import config from '../config';
import log from '../logger';

// If a universal tierAccessLevel has not been applied in the manifest,
// we apply ES-index-specific tiered access settings.
log.info(`[Server] applying ${config.tierAccessLevel || 'index-scoped'} middleware across indices.`);

// Middlewares for a schema serving the given indices. In namespace mode this
// is called once per index, for that index's own schema.
const getMiddlewares = (indices) => {
  switch (config.tierAccessLevel) {
    case 'libre':
      return [];
    case 'regular':
      return [buildTierAccessMiddleware(indices)];
    case 'private':
      return [buildAuthMiddleware(indices)];
    default:
      return [buildPerIndexTierAccessMiddleware(indices)];
  }
};

export default getMiddlewares;
