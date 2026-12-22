import { applyMiddleware } from 'graphql-middleware';
import { stitchSchemas } from '@graphql-tools/stitch';
import { RenameTypes, RenameRootFields } from '@graphql-tools/wrap';
import { makeExecutableSchema } from '@graphql-tools/schema';
import esInstance from './es/index';
import getResolver from './resolvers';
import getSchema from './schema';
import config from './config';
import getMiddlewares from './middlewares';
import { prefixForIndex } from './utils/utils';

function buildIndexSchema({ typeDefs, resolvers }) {
  return makeExecutableSchema({ typeDefs, resolvers });
}

// Create subschemas with transforms
function buildSubschema(schema, prefix) {
  const skipTypes = new Set(['Query', 'Mutation', 'Subscription', 'JSON', 'JSONObject', 'Date', 'DateTime', 'Accessibility', 'Format', 'BucketsForNestedStringAgg',
    'BucketsForNestedNumberAgg', 'BucketsForNestedMissingFields', 'BucketsForNestedTermsFields', 'BucketsForString']);

  return {
    schema,
    transforms: [
      new RenameTypes((name) => (skipTypes.has(name) ? name : `${prefix}_${name}`)),
      // Optional: namespace root fields
      new RenameRootFields((operation, name) => `${prefix}_${name}`),
    ],
  };
}

function stitchIndexSchemas(indexSchemas) {
  return stitchSchemas({
    subschemas: indexSchemas.map(({ schema, prefix }) => buildSubschema(schema, prefix)),
  });
}

// build schema and resolvers by parsing elastic search fields and types
export default function buildSchemaWithMiddleware() {
  if (config.esConfig.useNamespace) {
    const perIndex = config.esConfig.indices.map((cfg) => {
      const singleIndexConfig = { ...config.esConfig, indices: [cfg] };
      const typeDefs = getSchema(singleIndexConfig, esInstance);
      const resolvers = getResolver(singleIndexConfig, esInstance);
      // Access middleware goes on each index's own schema. The stitched
      // schema's root fields forward the original query arguments, so a
      // filter that middleware adds there never reaches Elasticsearch.
      const schema = applyMiddleware(
        buildIndexSchema({ typeDefs: `${typeDefs}`, resolvers }),
        ...getMiddlewares([cfg]),
      );
      const prefix = prefixForIndex(cfg);
      return { schema, prefix };
    });
    return stitchIndexSchemas(perIndex);
  }
  /* if non-namespaced */
  const typeDefs = getSchema(config.esConfig, esInstance);
  const resolvers = getResolver(config.esConfig, esInstance);
  const schema = makeExecutableSchema({
    typeDefs,
    resolvers,
  });
  return applyMiddleware(schema, ...getMiddlewares(config.esConfig.indices));
}
