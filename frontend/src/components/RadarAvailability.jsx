const HEALTH_MESSAGES = {
  partial_failure: 'Some sources could not synchronize. Available papers are shown; coverage may be incomplete.',
  syncing: 'Research sources are synchronizing.',
  stale: 'Indexed coverage has not been refreshed recently.',
  waiting: 'Waiting for the first source synchronization.',
  disabled: 'Automatic indexing is currently disabled.',
  indexed: 'Indexed research is available.',
};

export default function RadarAvailability({ data, mode, range, onSearch, onReset, onAnnual, onWiden, onIdea, query }) {
  const health = data.health;
  const preparing = health?.hasIndexedPapers === false;
  const shortPublicationWindow = mode === 'publication' && ['7', '30', '90'].includes(range);
  const searchTerm = query.trim();

  return (
    <>
      {health && (
        <p role="status" className="text-sm mb-4">
          {HEALTH_MESSAGES[health.state]}
          {!health.ingestionEnabled && ['indexed', 'stale', 'partial_failure'].includes(health.state) && ' Automatic updates are disabled.'}
        </p>
      )}
      <div className="flex flex-wrap gap-4 text-sm mb-4">
        {!data.empty && <button type="button" className="underline" onClick={onSearch}>Search all papers</button>}
        <button type="button" className="underline" disabled={!searchTerm} onClick={() => onIdea?.(searchTerm)}>Check this idea</button>
      </div>
      <details className="text-xs mb-5">
        <summary className="cursor-pointer">Source sync status ({health?.configuredJobs ?? data.sync.length} {health ? 'configured jobs' : 'saved job states'})</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          {data.sync.map(source => (
            <p key={source.key} className="border rounded-lg p-2">
              {source.provider} · {source.venueId?.toUpperCase()} {source.year} · {source.status}<br />
              Last success: {source.lastSuccessAt ? new Date(source.lastSuccessAt).toLocaleString() : 'Not synced'}
            </p>
          ))}
          {!data.sync.length && <p>Source diagnostics are unavailable.</p>}
        </div>
      </details>
      {data.records.length > 0 && <p className="text-xs mb-3">{data.records.length} papers loaded{data.nextCursor ? ' · More available' : ''}</p>}
      {data.empty && (
        <div className="radar-empty">
          <h2 className="font-serif-title text-2xl">{preparing ? 'Research Radar is getting ready.' : 'No papers match these filters.'}</h2>
          <p className="radar-empty-copy">
            {preparing ? 'The feed is waiting for its first indexed papers.' : mode === 'activity'
              ? 'Tracked sources have not yielded matching newly indexed papers in this period.'
              : searchTerm ? <>The Radar index has no matches for <strong>{searchTerm}</strong> with these filters.</> : 'The Radar index has no matches with these filters.'}
            {' '}Find Papers searches a wider set of sources.
            {shortPublicationWindow && ' Short publication windows require an exact publication date.'}
          </p>
          <div className="radar-empty-actions">
            <button type="button" className="radar-search-button" onClick={onSearch}>{preparing ? 'Find papers instead' : 'Search broader literature'}</button>
            {!preparing && <>
              <button type="button" className="underline" onClick={onReset}>Clear filters</button>
              {shortPublicationWindow || mode === 'activity' ? <button type="button" className="underline" onClick={onAnnual}>Browse publication year</button> : null}
              {onWiden && <button type="button" className="underline" onClick={onWiden}>Search all indexed years</button>}
            </>}
          </div>
        </div>
      )}
    </>
  );
}
