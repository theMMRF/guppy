import _ from 'lodash';
import { addTwoFilters, isRowLevelIndex } from '../utils/utils';
import log from '../logger';
import {
  getRequestResourceListFromFilter,
  buildFilterWithResourceList,
  getAccessibleResourcesFromArboristasync,
  checkIfUserCanRefreshServer,
} from './utils';
import config from '../config';
import CodedError from '../utils/error';
import requireMetadataAccess, { getRowReadableResources } from './metadataAccess';

export class AuthHelper {
  constructor(jwt) {
    this._jwt = jwt;
  }

  async initialize() {
    if (config.metadataAuthResource) {
      await requireMetadataAccess(this._jwt);
      this._metadataAuthorized = true;
      this._accessibleResourceList = [config.metadataAuthResource];
      this._unaccessibleResourceList = [];
      this._canRefresh = false; // use a rolling restart in collection-wide mode
      return;
    }
    try {
      const [accessibleResourceList, arboristResources] = await getAccessibleResourcesFromArboristasync(this._jwt);
      this._accessibleResourceList = accessibleResourceList;
      this._arboristResources = arboristResources;
      log.debug('[AuthHelper] accessible resources:', this._accessibleResourceList);
      this._canRefresh = await checkIfUserCanRefreshServer(this._arboristResources);
      log.debug('[AuthHelper] can user refresh:', this._canRefresh);

      const promiseList = [];
      config.esConfig.indices.forEach(({ index, type }) => {
        const subListPromise = this.getOutOfScopeResourceList(index, type);
        promiseList.push(subListPromise);
      });
      const listResult = await Promise.all(promiseList);

      this._unaccessibleResourceList = [];
      listResult.forEach((list) => {
        this._unaccessibleResourceList = _.union(this._unaccessibleResourceList, list);
      });
      log.debug('[AuthHelper] unaccessible resources:', this._unaccessibleResourceList);
    } catch (err) {
      log.error('[AuthHelper] error when initializing:', err);
    }
  }

  getAccessibleResources() {
    return this._accessibleResourceList;
  }

  getCanRefresh() {
    return this._canRefresh;
  }

  getUnaccessibleResources() {
    return this._unaccessibleResourceList;
  }

  async getOutOfScopeResourceList(esIndex, esType, filter, filterSelf) {
    const requestResourceList = await getRequestResourceListFromFilter(
      esIndex,
      esType,
      filter,
      filterSelf,
    );
    log.debug('[AuthHelper] filter:', filter);
    log.debug(`[AuthHelper] request resource list: [${requestResourceList.join(', ')}]`);
    const outOfScopeResourceList = _.difference(requestResourceList, this._accessibleResourceList);
    log.debug(`[AuthHelper] out-of-scope resource list: [${outOfScopeResourceList.join(', ')}]`);
    return outOfScopeResourceList;
  }

  // In collection mode, limits a row-level index to rows the caller may read.
  // Applied where each index queries ES, not in the stitched-schema middleware.
  // The mapping is fetched once per request, on first use by a row-level index.
  async applyRowFilter(filter, esIndex) {
    if (!config.metadataAuthResource || !isRowLevelIndex(esIndex)) return filter;
    if (this._metadataAuthorized !== true) {
      throw new CodedError(503, 'Authorization service unavailable');
    }
    if (!this._rowReadableResources) {
      this._rowReadableResources = getRowReadableResources(this._jwt);
    }
    const resources = await this._rowReadableResources;
    return addTwoFilters(filter, buildFilterWithResourceList(resources));
  }

  applyAccessibleFilter(filter) {
    if (config.metadataAuthResource && this._metadataAuthorized === true) return filter;
    const accessiblePart = buildFilterWithResourceList(this._accessibleResourceList);
    const appliedFilter = addTwoFilters(filter, accessiblePart);
    return appliedFilter;
  }

  applyUnaccessibleFilter(filter) {
    if (config.metadataAuthResource && this._metadataAuthorized === true) {
      return { IN: { _id: [] } };
    }
    const unaccessiblePart = buildFilterWithResourceList(this._unaccessibleResourceList);
    const appliedFilter = addTwoFilters(filter, unaccessiblePart);
    return appliedFilter;
  }

  getDefaultFilter(accessibility) {
    if (accessibility === 'all') {
      return {};
    }
    if (accessibility === 'accessible') {
      return this.applyAccessibleFilter();
    }
    if (accessibility === 'unaccessible') {
      return this.applyUnaccessibleFilter();
    }
    throw new Error(`Invalid accessibility argument: ${accessibility}`);
  }
}

const getAuthHelperInstance = async (jwt) => {
  const authHelper = new AuthHelper(jwt);
  await authHelper.initialize();
  return authHelper;
};

export default getAuthHelperInstance;
