import { firstLetterUpperCase } from '../../utils/utils';
import authMWResolver from '../authMiddleware/resolvers';
import { tierAccessResolver, hideNumberResolver } from '../tierAccessMiddleware/resolvers';

const buildPerIndexTierAccessMiddleware = (indices) => {
  const perIndexTierAccessMiddleware = { Query: {} };
  let atLeastOneIndexIsRegularAccess = false;

  indices.forEach((item) => {
    if (item.tier_access_level === 'private') {
      perIndexTierAccessMiddleware.Query[item.type] = authMWResolver;
      perIndexTierAccessMiddleware.Aggregation = {
        ...perIndexTierAccessMiddleware.Aggregation,
        [item.type]: authMWResolver,
      };
    } else if (item.tier_access_level === 'regular') {
      atLeastOneIndexIsRegularAccess = true;
      perIndexTierAccessMiddleware.Query[item.type] = tierAccessResolver({
        isRawDataQuery: true,
        esType: item.type,
        esIndex: item.index,
      });
      perIndexTierAccessMiddleware.Aggregation = {
        ...perIndexTierAccessMiddleware.Aggregation,
        [item.type]: tierAccessResolver({ esType: item.type, esIndex: item.index }),
      };
      const aggregationName = `${firstLetterUpperCase(item.type)}Aggregation`;
      perIndexTierAccessMiddleware[aggregationName] = {
        _totalCount: hideNumberResolver(true),
      };
    }
    // No additional resolvers necessary for tier_access_level == 'libre'
  });

  if (atLeastOneIndexIsRegularAccess) {
    perIndexTierAccessMiddleware.RegularAccessHistogramForNumber = {
      histogram: hideNumberResolver(false),
      asTextHistogram: hideNumberResolver(false),
      _totalCount: hideNumberResolver(true),
      _cardinalityCount: hideNumberResolver(true),
    };
    perIndexTierAccessMiddleware.RegularAccessHistogramForString = {
      histogram: hideNumberResolver(false),
      asTextHistogram: hideNumberResolver(false),
      _totalCount: hideNumberResolver(true),
      _cardinalityCount: hideNumberResolver(true),
    };
  }
  return perIndexTierAccessMiddleware;
};

export default buildPerIndexTierAccessMiddleware;
