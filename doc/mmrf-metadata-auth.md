# MMRF metadata access

This MMRF image uses Guppy's stock private tier (`tierAccessLevel: private`). On each request Guppy asks Arborist (`POST /auth/mapping`) which resources the caller can `read` with service `guppy` (or `*`). Every query, aggregation, count and download is then limited to rows whose `auth_resource_path` is one of those resources.

Every row of every configured index needs `auth_resource_path`; rows without it are hidden. The MMRF ETL writes each row's project resource, `/programs/<program>/projects/<project>`. Rows that span projects (the gene, mutation and CNV summaries) get `/mmrf_metadata`.

The MMRF schema is namespaced: one schema per index, stitched into one. Access middleware is applied to each index's own schema before stitching (`src/server/buildSchema.js`). The stitched schema's root fields forward the original query arguments, so a filter added by middleware at that level never reaches Elasticsearch.

In the private tier the middleware also sets `accessibility: accessible`. A facet that skips its own filter (`filterSelf: false`) then still keeps the auth filter.

Tokens come from a bearer `Authorization` header or the `access_token` cookie. Without a token, Arborist answers for the anonymous user. Responses are private and non-cacheable, and the health endpoint reports only status.

Run focused tests:

```sh
npm test -- src/server/__tests__/privateTierFilter.test.js --runInBand
```
