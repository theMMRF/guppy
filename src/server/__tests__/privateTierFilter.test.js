import nock from 'nock';
import { graphql } from 'graphql';
import getAuthHelperInstance from '../auth/authHelper';
import esInstance from '../es/index';
import buildSchemaWithMiddleware from '../buildSchema';
import downloadRouter from '../download';

jest.mock('../config', () => ({
  arboristEndpoint: 'http://arborist-test',
  tierAccessLevel: 'private',
  esQueryCache: { ttlSeconds: 0, maxSize: 0 },
  esConfig: {
    host: 'http://es-test',
    useNamespace: true,
    authFilterField: 'auth_resource_path',
    indices: [
      { index: 'case_centric', type: 'case_centric' },
      { index: 'gene_centric', type: 'gene_centric' },
    ],
  },
}));
jest.mock('../logger');

const RELEASED = '/programs/MMRF/projects/COMMPASS';
const EMBARGOED = '/programs/MMRF/projects/Impact-Study';
const AUTH_CLAUSE = JSON.stringify({ terms: { auth_resource_path: [RELEASED] } });
const MAPPINGS = {
  case_centric: {
    case_id: { type: 'keyword' },
    auth_resource_path: { type: 'keyword' },
    age_at_diagnosis: { type: 'long' },
    diagnoses: { type: 'nested', properties: { primary_diagnosis: { type: 'keyword' } } },
  },
  gene_centric: { gene_id: { type: 'keyword' }, auth_resource_path: { type: 'keyword' } },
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
  schema = buildSchemaWithMiddleware();
});

beforeEach(() => { bodies = []; });
afterEach(() => { nock.cleanAll(); });

// The caller may read COMMPASS with Guppy, but only download Impact-Study.
const mockArborist = () => nock('http://arborist-test').post('/auth/mapping').reply(200, {
  [RELEASED]: [{ service: 'guppy', method: 'read' }],
  [EMBARGOED]: [{ service: 'fence', method: 'read-storage' }],
});

const run = async (source, variableValues) => {
  mockArborist();
  const authHelper = await getAuthHelperInstance('token');
  bodies = []; // drop the auth helper's own resource-list lookups
  return graphql({
    schema, source, variableValues, contextValue: { authHelper },
  });
};

test('namespaced queries, counts and facets only reach readable projects', async () => {
  const result = await run(`query ($facets: JSON) {
    CaseCentric_case_centric(filter: {IN: {auth_resource_path: ["${EMBARGOED}"]}}) { case_id }
    CaseCentric__aggregation {
      case_centric(filter: $facets, filterSelf: false) {
        _totalCount
        auth_resource_path { _totalCount histogram { key count } }
        age_at_diagnosis { histogram { key count } }
        diagnoses { primary_diagnosis { histogram { key count } } }
      }
    }
    GeneCentric_gene_centric { gene_id }
  }`, {
    facets: {
      AND: [
        { IN: { auth_resource_path: [EMBARGOED] } },
        { nested: { path: 'diagnoses', AND: [{ IN: { 'diagnoses.primary_diagnosis': ['SMM'] } }] } },
        { OR: [{ IN: { age_at_diagnosis: [60] } }, { IN: { case_id: ['c1'] } }] },
      ],
    },
  });
  // the fake ES returns no aggregation buckets; only its parsing may fail
  (result.errors || []).forEach((e) => expect(e.message).toMatch(/^Cannot read properties of undefined/));
  expect(bodies.filter((b) => b.index === 'case_centric').length).toBeGreaterThanOrEqual(4);
  expect(bodies.filter((b) => b.index === 'gene_centric')).toHaveLength(1);
  bodies.forEach(({ body }) => expect(JSON.stringify(body.query)).toContain(AUTH_CLAUSE));
  // A skipped facet condition must not become the auth filter inside a nested
  // query (auth_resource_path is on the root document) or an OR (which widens it).
  const inner = [];
  JSON.stringify(bodies.map((b) => b.body.query), (key, value) => {
    if (key === 'nested') inner.push(value.query);
    if (key === 'should') inner.push(value);
    return value;
  });
  expect(inner.length).toBeGreaterThan(1);
  inner.forEach((q) => expect(JSON.stringify(q)).not.toContain('auth_resource_path'));
});

// Upstream #331 added contains_any, contains_all, excludes_any and excludes_all.
// None of them may widen what the caller can read, on rows, counts or facets.
test('upstream filter operators keep the auth filter on every query', async () => {
  const facets = {
    OR: [
      { contains_any: { auth_resource_path: [EMBARGOED] } },
      { excludes_any: { auth_resource_path: [RELEASED] } },
      { excludes_all: { auth_resource_path: [RELEASED, EMBARGOED] } },
      { '!=': { auth_resource_path: RELEASED } },
      { contains_all: { case_id: ['c1'] } },
    ],
  };
  const result = await run(`query ($facets: JSON) {
    CaseCentric_case_centric(filter: $facets) { case_id }
    CaseCentric__aggregation {
      raw: case_centric(filter: $facets) { _totalCount }
      facet: case_centric(filter: $facets, filterSelf: false) {
        _totalCount
        auth_resource_path { _totalCount _cardinalityCount histogram { key count } }
        case_id { _totalCount _cardinalityCount histogram { key count } }
      }
    }
  }`, { facets });
  (result.errors || []).forEach((e) => expect(e.message).toMatch(/^Cannot read properties of undefined/));
  expect(bodies.length).toBeGreaterThanOrEqual(8);
  bodies.forEach(({ body }) => {
    expect(JSON.stringify(body.query)).toContain(AUTH_CLAUSE);
    // the auth clause must be required, never one branch of an OR
    const shoulds = [];
    JSON.stringify(body.query, (key, value) => {
      if (key === 'should') shoulds.push(value);
      return value;
    });
    shoulds.forEach((s) => expect(JSON.stringify(s)).not.toContain(AUTH_CLAUSE));
  });
});

test('download only returns readable projects', async () => {
  mockArborist();
  const req = { body: { type: 'case_centric', fields: ['case_id'] }, headers: { authorization: 'Bearer token' } };
  const next = jest.fn();
  await downloadRouter(req, { setHeader: jest.fn(), send: jest.fn() }, next);
  expect(next).not.toHaveBeenCalled();
  expect(JSON.stringify(bodies[bodies.length - 1].body.query)).toContain(AUTH_CLAUSE);
});
