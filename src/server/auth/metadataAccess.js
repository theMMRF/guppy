import fetch from 'node-fetch';
import config from '../config';
import CodedError from '../utils/error';

// A deployment may authorize its entire metadata collection as one resource.
// This is for indices shared by all approved users which lack row-level ACLs.
// It never grants access merely because a token is present.
export default async function requireMetadataAccess(jwt) {
  if (!jwt) throw new CodedError(401, 'An access token is required');
  let response;
  try {
    response = await fetch(`${config.arboristEndpoint}/auth/request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user: { token: jwt },
        requests: [{
          resource: config.metadataAuthResource,
          action: { service: 'guppy', method: 'read' },
        }],
      }),
      timeout: 10000,
    });
  } catch (err) {
    throw new CodedError(503, 'Authorization service unavailable');
  }
  if (response.status === 401 || response.status === 403) {
    throw new CodedError(response.status, 'Metadata access denied');
  }
  if (!response.ok) throw new CodedError(503, 'Authorization service unavailable');
  let result;
  try {
    result = await response.json();
  } catch (err) {
    throw new CodedError(503, 'Authorization service unavailable');
  }
  if (result.auth !== true) throw new CodedError(403, 'Metadata access denied');
}

// Resources the caller may read with Guppy, for indices whose rows carry the
// project's Arborist path. Any failure denies access rather than returning
// an empty or partial list.
export async function getRowReadableResources(jwt) {
  let response;
  try {
    response = await fetch(`${config.arboristEndpoint}/auth/mapping`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}` },
      timeout: 10000,
    });
  } catch (err) {
    throw new CodedError(503, 'Authorization service unavailable');
  }
  if (response.status === 401 || response.status === 403) {
    throw new CodedError(response.status, 'Metadata access denied');
  }
  if (!response.ok) throw new CodedError(503, 'Authorization service unavailable');
  let mapping;
  try {
    mapping = await response.json();
  } catch (err) {
    throw new CodedError(503, 'Authorization service unavailable');
  }
  const entries = mapping && typeof mapping === 'object' && !Array.isArray(mapping)
    ? Object.entries(mapping) : null;
  if (!entries || !entries.every(([, permissions]) => Array.isArray(permissions)
    && permissions.every((p) => p && typeof p === 'object' && !Array.isArray(p)))) {
    throw new CodedError(503, 'Authorization service unavailable');
  }
  return entries.filter(([, permissions]) => permissions.some(
    (p) => ['guppy', '*'].includes(p.service) && ['read', '*'].includes(p.method),
  )).map(([resource]) => resource);
}
