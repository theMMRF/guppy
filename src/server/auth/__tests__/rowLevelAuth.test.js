import nock from 'nock';
import getAuthHelperInstance from '../authHelper';
import getFilterObj from '../../es/filter';
import downloadRouter from '../../download';
import esInstance from '../../es/index';

jest.mock('../../config', () => ({
  arboristEndpoint: 'http://arborist-test',
  metadataAuthResource: '/mmrf_metadata',
  tierAccessLevel: 'private',
  esConfig: {
    authFilterField: 'auth_resource_path',
    indices: [
      { index: 'case_centric', type: 'case_centric', row_level_auth: true },
      { index: 'gene_centric', type: 'gene_centric' },
    ],
  },
}));
jest.mock('../../es/index', () => ({
  getESIndexConfigByType: jest.fn(() => ({ index: 'case_centric' })),
  downloadData: jest.fn(async () => []),
}));
jest.mock('../../logger');

const RELEASED = '/programs/MMRF/projects/COMMPASS';
const EMBARGOED = '/programs/MMRF/projects/Impact-Study';
const ROWS = { IN: { auth_resource_path: [RELEASED] } };

const allowMetadata = () => nock('http://arborist-test').post('/auth/request').reply(200, { auth: true });
const es = { paths: { case_centric: { getFieldInfo: () => ({ type: 'keyword' }) } } };
const mapping = (status, body) => nock('http://arborist-test').post('/auth/mapping').reply(status, body);

afterEach(() => { nock.cleanAll(); jest.clearAllMocks(); });

test('row-level indices only show rows whose project the caller can read with guppy', async () => {
  allowMetadata();
  mapping(200, {
    [RELEASED]: [{ service: 'guppy', method: 'read' }],
    // downloading files is not the same as seeing them in the cohort builder
    [EMBARGOED]: [{ service: 'fence', method: 'read-storage' }],
    '/mmrf_metadata': [{ service: 'guppy', method: 'read' }],
  });
  const helper = await getAuthHelperInstance('approved');
  const filter = { '=': { 'demographic.gender': 'female' } };
  const rows = { IN: { auth_resource_path: [RELEASED, '/mmrf_metadata'] } };

  expect(helper.applyAccessibleFilter(filter, 'case_centric')).toEqual({ AND: [filter, rows] });
  expect(helper.applyAccessibleFilter(undefined, 'case_centric')).toEqual(rows);
  // other indices keep collection-wide access
  expect(helper.applyAccessibleFilter(filter, 'gene_centric')).toEqual(filter);
  expect(helper.getDefaultFilter('all', 'gene_centric')).toEqual({});
});

test('an aggregation that drops its own field\'s clause still filters rows', async () => {
  allowMetadata();
  mapping(200, { [RELEASED]: [{ service: '*', method: '*' }] });
  const helper = await getAuthHelperInstance('approved');
  expect(helper.getDefaultFilter('all', 'case_centric')).toEqual(ROWS);
  expect(helper.getDefaultFilter('accessible', 'case_centric')).toEqual(ROWS);
  expect(getFilterObj(es, 'case_centric', helper.getDefaultFilter('unaccessible', 'case_centric')))
    .toEqual({ match_none: {} });

  // facet counts on auth_resource_path itself (filterSelf: false) while the
  // caller asks for a project they can't read
  const esFilter = getFilterObj(
    es,
    'case_centric',
    helper.applyAccessibleFilter({ IN: { auth_resource_path: [EMBARGOED] } }, 'case_centric'),
    'auth_resource_path',
    false,
    helper.getDefaultFilter('all', 'case_centric'),
  );
  expect(JSON.stringify(esFilter)).toContain(RELEASED);
  expect(JSON.stringify(esFilter)).not.toContain(EMBARGOED);
});

test.each([
  [401, {}, 401], [403, {}, 403], [500, {}, 503], [200, 'not-json', 503], [200, [], 503],
])('a failed mapping lookup denies access (%s)', async (status, body, expected) => {
  allowMetadata();
  mapping(status, body);
  await expect(getAuthHelperInstance('token')).rejects.toMatchObject({ code: expected });
});

test('metadata denial stops before the mapping lookup', async () => {
  nock('http://arborist-test').post('/auth/request').reply(200, { auth: false });
  const lookup = mapping(200, {});
  await expect(getAuthHelperInstance('denied')).rejects.toMatchObject({ code: 403 });
  expect(lookup.isDone()).toBe(false);
});

test('download filters rows of a row-level index', async () => {
  allowMetadata();
  mapping(200, { [RELEASED]: [{ service: 'guppy', method: 'read' }] });
  const req = { body: { type: 'case_centric', fields: ['case_id'] }, headers: { authorization: 'Bearer approved' } };
  const next = jest.fn();
  await downloadRouter(req, { setHeader: jest.fn(), send: jest.fn() }, next);
  expect(next).not.toHaveBeenCalled();
  expect(esInstance.downloadData).toHaveBeenCalledWith(expect.objectContaining({ filter: ROWS }));
});
