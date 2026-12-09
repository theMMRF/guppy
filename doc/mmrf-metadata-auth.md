# MMRF authenticated metadata collection

This MMRF image authorizes its configured metadata indices as one collection. `METADATA_AUTH_RESOURCE` defaults to `/mmrf_metadata`. It requires site-wide private tier access and a real Arborist service; libre, mock and internal-local-test configurations fail startup instead of silently disabling protection.

This default is intentional for the MMRF deployment branch, not an upstream Gen3 default. The current upstream Helm deployment does not expose arbitrary environment variables for an opt-in switch. Removing the default alone would disable collection authorization in the coordinated deployment. The startup rejection of incompatible configurations is intentional; use the existing image for legacy environments until their rollout is ready.

Every GraphQL query and metadata download requires a caller token. Bearer headers and the `access_token` browser cookie are supported. Arborist checks `guppy/read` on the collection resource. A successful check permits the user's query against all configured indices without referencing a nonexistent per-record ACL field. No token, permission denial, malformed authorization response, and authorization-service failure all deny access. Anonymous `/open` grants cannot bypass the token requirement.

By default this is collection-level authorization: every approved account can query every row. Indices that also need per-project filtering opt in to row-level authorization (below).

## Row-level indices (`row_level_auth`)

Add `"row_level_auth": true` to an entry in `esConfig.indices` (Helm `guppy.indices`) to hide rows from projects the caller can't read. For example, an embargoed project's cases are hidden in the cohort builder for users outside its group:

```json
{ "index": "case_centric", "type": "case_centric", "row_level_auth": true }
```

For these indices Guppy also asks Arborist (`POST /auth/mapping` with the caller's token) for every resource the caller can `read` with service `guppy` (or `*`). It then adds `IN auth_resource_path: [<those resources>]` to every query, aggregation, histogram and download. A caller with no matching resources sees no rows. A rejected token gives 401 or 403. Any other mapping failure gives 503 and never widens access. Aggregations that skip their own field's filter (`filterSelf: false`) still apply the row filter.

Each row needs an `auth_resource_path` keyword equal to its project resource, `/programs/<program>/projects/<project>`. The MMRF ETL writes it on `case`, `file`, `project` and `case_centric`. Enable the flag only after the indices have been rebuilt with that field. Rows without it are hidden. Indices without the flag keep collection-level access.

Grant `guppy` `read` on each project in `user.yaml` alongside the usual `/mmrf_metadata` grant. Policies that grant only `fence` `read-storage` don't make rows visible.

`read-storage` is not checked or granted. Guppy's `/download` exports metadata, not the protected repository files managed by Fence. Responses are private and non-cacheable. The public health endpoint reports only health status, not the list of Elasticsearch indices.

In collection mode `_refresh` is deliberately unavailable; use a rolling restart to refresh the schema. This avoids granting a schema-administration capability to metadata readers. Existing per-record authorization test fixtures remain separate from this MMRF mode.

Run focused tests:

```sh
npm test -- src/server/auth/__tests__/metadataAccess.test.js src/server/auth/__tests__/rowLevelAuth.test.js --runInBand
```

Coordinate rollout with `gen3-analysis`, `ppmmrf`, the dev `mmrf-users` policy and dev GitOps values. Do not deploy this image against unchanged libre values.
