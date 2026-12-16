function readLookup(query) {
  const term = query.q ?? query.query ?? '';
  const limit = readPositiveInteger(query.limit, 10, 25);
  if (typeof term !== 'string' || term.length > 200 || !limit) return null;
  return { searchTerm: term.trim(), limit };
}

function readPositiveInteger(value, fallback, maximum) {
  if (value == null) return fallback;
  if (typeof value !== 'string' || !/^\d{1,8}$/.test(value)) return null;
  const number = Number(value);
  return number > 0 && number <= maximum ? number : null;
}

function readOpenAlexId(value, prefix) {
  const match = value.match(/^(?:https:\/\/openalex\.org\/)?([ai]\d{1,20})$/i);
  const id = match?.[1].toUpperCase();
  return id?.startsWith(prefix) ? id : null;
}

module.exports = { readLookup, readPositiveInteger, readOpenAlexId };
