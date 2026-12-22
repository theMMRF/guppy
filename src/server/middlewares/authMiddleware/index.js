import authMWResolver from './resolvers';

// apply this middleware to all es types' data/aggregation resolvers
const buildAuthMiddleware = (indices) => {
  const typeMapping = indices.reduce((acc, item) => {
    acc[item.type] = authMWResolver;
    return acc;
  }, {});
  return {
    Query: { ...typeMapping },
    Aggregation: { ...typeMapping },
  };
};

export default buildAuthMiddleware;
