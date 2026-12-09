import nock from 'nock';
import { graphql } from 'graphql';
import { applyMiddleware } from 'graphql-middleware';
import { stitchSchemas } from '@graphql-tools/stitch';
import { RenameTypes, RenameRootFields } from '@graphql-tools/wrap';
import { makeExecutableSchema } from '@graphql-tools/schema';
import getAuthHelperInstance from '../authHelper';
import esInstance from '../../es/index';
import getSchema from '../../schema';
import getResolver from '../../resolvers';
import middlewares from '../../middlewares';
import downloadRouter from '../../download';
import config from '../../config';
import { prefixForIndex } from '../../utils/utils';

jest.mock('../../config', () => ({
  arboristEndpoint: 'http://arborist-test',
  metadataAuthResource: '/mmrf_metadata',
  tierAccessLevel: 'private',
  esQueryCache: { ttlSeconds: 0, maxSize: 0 },
  esConfig: {
    host: 'http://es-test',
    useNamespace: true,
    authFilterField: 'auth_resource_path',
    indices: [
      { index: 'case_centric', type: 'case_centric', row_level_auth: true },
      { index: 'gene_centric', type: 'gene_centric' },
    ],
  },
}));
jest.mock('../../logger');

const RELEASED = '/programs/MMRF/projects/COMMPASS';
const EMBARGOED = '/programs/MMRF/projects/Impact-Study';
const MAPPINGS = {
  case_centric: {
    case_id: { type: 'keyword' },
    auth_resource_path: { type: 'keyword' },
    age_at_diagnosis: { type: 'long' },
    diagnoses: { type: 'nested', properties: { primary_diagnosis: { type: 'keyword' } } },
  },
  gene_centric: { gene_id: { type: 'keyword' } },
};

let bodies;
let schema;

beforeAll(async () => {
  esInstance.client = {
    indices: {
      getMapping: async ({ index }) => ({
        body: { [index]: { mappings: { properties: MAPPINGS[index] } } },
      }),
    },
    search: async ({ index, body }) => {
      bodies.push({ index, body });
      return { body: { hits: { total: { value: 0, relation: 'eq' }, hits: [] } } };
    },
    scroll: async () => ({ body: { hits: { hits: [] } } }),
    clearScroll: async () => ({}),
  };
  await esInstance.initialize();
  // Same stitching as server.js in namespace mode (the MMRF default).
  const subschemas = config.esConfig.indices.map((cfg) => {
    const single = { ...config.esConfig, indices: [cfg] };
    const prefix = prefixForIndex(cfg);
    return {
      schema: makeExecutableSchema({
        typeDefs: `${getSchema(single, esInstance)}`,
        resolvers: getResolver(single, esInstance),
      }),
      transforms: [
        new RenameTypes((name) => (['Query', 'JSON', 'Accessibility', 'Format'].includes(name) ? name : `${prefix}_${name}`)),
        new RenameRootFields((op, name) => `${prefix}_${name}`),
      ],
    };
  });
  schema = applyMiddleware(stitchSchemas({ subschemas }), ...middlewares);
});

beforeEach(() => { bodies = []; });
afterEach(() => { nock.cleanAll(); });

const allowMetadata = () => nock('http://arborist-test').post('/auth/request').reply(200, { auth: true });
const mapping = (status, body) => nock('http://arborist-test').post('/auth/mapping').reply(status, body);

const signIn = async () => {
  allowMetadata();
  mapping(200, {
    [RELEASED]: [{ service: 'guppy', method: 'read' }],
    // downloading files is not the same as seeing them in the cohort builder
    [EMBARGOED]: [{ service: 'fence', method: 'read-storage' }],
  });
  return getAuthHelperInstance('approved');
};

const run = async (source, variableValues) => graphql({
  schema, source, variableValues, contextValue: { authHelper: await signIn() },
});

const nestedQueries = (node) => {
  if (!node || typeof node !== 'object') return [];
  const own = node.nested ? [node.nested.query] : [];
  return own.concat(...Object.values(node).map(nestedQueries));
};

test('every cohort builder query on a row-level index only reaches readable projects', async () => {
  const result = await run(`query ($facets: JSON) {
    CaseCentric_case_centric(filter: {IN: {auth_resource_path: ["${EMBARGOED}"]}}) { case_id }
    CaseCentric__aggregation {
      case_centric(filter: $facets, filterSelf: false, accessibility: all) {
        _totalCount
        auth_resource_path { histogram { key count } _totalCount _cardinalityCount }
        age_at_diagnosis { histogram { key count } }
        diagnoses { primary_diagnosis { histogram { key count } } }
      }
    }
  }`, {
    facets: {
      AND: [
        { IN: { auth_resource_path: [EMBARGOED] } },
        { nested: { path: 'diagnoses', AND: [{ IN: { 'diagnoses.primary_diagnosis': ['SMM'] } }] } },
      ],
    },
  });
  // the fake ES returns no aggregation buckets; only its parsing may fail
  (result.errors || []).forEach((e) => expect(e.message).toMatch(/^Cannot read properties of undefined/));
  const queries = bodies.filter((b) => b.index === 'case_centric');
  expect(queries.length).toBeGreaterThanOrEqual(6);
  queries.forEach(({ body }) => {
    expect(JSON.stringify(body.query))
      .toContain(JSON.stringify({ terms: { auth_resource_path: [RELEASED] } }));
    // the project clause stays at the document root, never inside a nested query
    nestedQueries(body.query).forEach((q) => expect(JSON.stringify(q)).not.toContain('auth_resource_path'));
  });
});

test('indices without the flag keep collection-wide access without a mapping lookup', async () => {
  allowMetadata();
  const lookup = mapping(500, {});
  const authHelper = await getAuthHelperInstance('approved');
  const result = await graphql({ schema, source: '{ GeneCentric_gene_centric { gene_id } }', contextValue: { authHelper } });
  expect(result.errors).toBeUndefined();
  expect(lookup.isDone()).toBe(false);
  expect(bodies).toHaveLength(1);
  expect(JSON.stringify(bodies)).not.toContain('auth_resource_path');
});

test.each([
  [401, {}, 401], [403, {}, 403], [500, {}, 503], [200, 'not-json', 503], [200, [], 503],
  [200, { [RELEASED]: [{ service: 'guppy', method: 'read' }], [EMBARGOED]: [null] }, 503],
  [200, { [RELEASED]: [{ service: 'guppy', method: 'read' }], [EMBARGOED]: [[]] }, 503],
])('a failed mapping lookup denies row-level queries (%s %j)', async (status, body, expected) => {
  allowMetadata();
  mapping(status, body);
  const authHelper = await getAuthHelperInstance('token');
  const result = await graphql({ schema, source: '{ CaseCentric_case_centric { case_id } }', contextValue: { authHelper } });
  expect(result.errors[0].extensions.http.status).toBe(expected);
  expect(bodies).toHaveLength(0);
});

test('download filters rows of a row-level index', async () => {
  allowMetadata();
  mapping(200, { [RELEASED]: [{ service: 'guppy', method: 'read' }] });
  const req = { body: { type: 'case_centric', fields: ['case_id'] }, headers: { authorization: 'Bearer approved' } };
  const next = jest.fn();
  await downloadRouter(req, { setHeader: jest.fn(), send: jest.fn() }, next);
  expect(next).not.toHaveBeenCalled();
  expect(JSON.stringify(bodies[0].body.query)).toContain(RELEASED);
});
