import { firstLetterUpperCase } from '../../utils/utils';
import { tierAccessResolver, hideNumberResolver } from './resolvers';

// apply this middleware to all es types' data/aggregation resolvers
const buildTierAccessMiddleware = (indices) => {
  const tierAccessMiddleware = {};
  const queryTypeMapping = {};
  const aggsTypeMapping = {};
  const totalCountTypeMapping = {};
  indices.forEach((item) => {
    queryTypeMapping[item.type] = tierAccessResolver({
      isRawDataQuery: true,
      esType: item.type,
      esIndex: item.index,
    });
    aggsTypeMapping[item.type] = tierAccessResolver({
      esType: item.type,
      esIndex: item.index,
    });
    const aggregationName = `${firstLetterUpperCase(item.type)}Aggregation`;
    totalCountTypeMapping[aggregationName] = {
      _totalCount: hideNumberResolver(true),
    };
  });

  tierAccessMiddleware.Query = {
    ...queryTypeMapping,
  };
  tierAccessMiddleware.Aggregation = {
    ...aggsTypeMapping,
  };
  tierAccessMiddleware.HistogramForNumber = {
    histogram: hideNumberResolver(false),
    asTextHistogram: hideNumberResolver(false),
    _totalCount: hideNumberResolver(true),
    _cardinalityCount: hideNumberResolver(true),
  };
  tierAccessMiddleware.HistogramForString = {
    histogram: hideNumberResolver(false),
    asTextHistogram: hideNumberResolver(false),
    _totalCount: hideNumberResolver(true),
    _cardinalityCount: hideNumberResolver(true),
  };
  Object.keys(totalCountTypeMapping).forEach((key) => {
    tierAccessMiddleware[key] = totalCountTypeMapping[key];
  });
  return tierAccessMiddleware;
};

export default buildTierAccessMiddleware;
