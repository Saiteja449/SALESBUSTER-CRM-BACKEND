// Stream matching documents in batches. A page limit here would bias totals
// before embedded call filtering and cross-collection deduplication.
export async function* queryRows(query) {
  const rows = typeof query.lean === "function" ? query.lean() : query;
  if (typeof rows.cursor === "function") {
    yield* rows.cursor({ batchSize: 250 });
  } else {
    yield* (await rows) || [];
  }
}
