import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import readingRoom from '../assets/archive-reading-room.webp';
import {
  Search,
  X,
  Loader2,
  FileText,
  SlidersHorizontal,
  Building2,
  Globe,
  Users,
  Lightbulb,
  ArrowRight,
  Bell,
} from 'lucide-react';

export default function DiscoverSearchBar({
  searchQuery = '',
  onSearch,
  loadingTheses = false,
  searchMode = 'publications',
  onChangeSearchMode,
  onSelectAuthor,
  selectedPublicationType = 'all',
  onChangePublicationType,
  hasPdfOnly = false,
  hasCodeOnly = false,
  hasDatasetOnly = false,
  onToggleHasCodeOnly,
  onToggleHasDatasetOnly,
  onToggleHasPdfOnly,
  isOpenAccessOnly = false,
  onToggleIsOpenAccessOnly,
  onToggleFilterDrawer,
  activeFilterCount = 0,
  filtersOpen = false,
  onOpenCoverage,
  onOpenTopicCheck,
  onFollowSearch,
}) {
  const [inputValue, setInputValue] = useState(searchQuery);
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const debounceTimerRef = useRef(null);

  const [authorCandidates, setAuthorCandidates] = useState([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [showAuthorDropdown, setShowAuthorDropdown] = useState(false);
  const [authorError, setAuthorError] = useState('');
  const authorDropdownRef = useRef(null);
  const authorSearchTimerRef = useRef(null);
  const authorRequestIdRef = useRef(0);
  const candidateQueryRef = useRef('');

  useEffect(() => {
    setSuggestions([]); setSuggestionIndex(-1);
    if (searchMode === 'authors' || inputValue.trim().length < 2 || !showSuggestions) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      axios.get('/api/research/suggestions', { params: { q: inputValue.trim() }, signal: controller.signal })
        .then(({ data }) => { if (!controller.signal.aborted) setSuggestions(data.suggestions || []); }).catch(() => {});
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [inputValue, searchMode, showSuggestions]);

  useEffect(() => {
    return () => {
      if (authorSearchTimerRef.current) clearTimeout(authorSearchTimerRef.current);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (authorDropdownRef.current && !authorDropdownRef.current.contains(e.target)) {
        ++authorRequestIdRef.current;
        clearTimeout(authorSearchTimerRef.current);
        setLoadingCandidates(false);
        setShowAuthorDropdown(false);
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    setInputValue(searchQuery);
  }, [searchQuery]);

  const triggerSearch = (query) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    if (onSearch) {
      onSearch(query.trim());
    }
  };

  const handleChange = (e) => {
    const val = e.target.value;
    setInputValue(val);
    setShowSuggestions(true);
    setSuggestionIndex(-1);

    if (searchMode === 'authors') {
      if (authorSearchTimerRef.current) clearTimeout(authorSearchTimerRef.current);
      const requestId = ++authorRequestIdRef.current;
      setAuthorError('');
      setAuthorCandidates([]);
      setShowAuthorDropdown(false);
      candidateQueryRef.current = '';
      setLoadingCandidates(false);
      if (val.trim().length >= 2) {
        authorSearchTimerRef.current = setTimeout(async () => {
          const queryUsed = val.trim();
          try {
            setLoadingCandidates(true);
            const res = await axios.get('/api/authors/search', { params: { q: queryUsed, limit: 6 } });
            if (requestId !== authorRequestIdRef.current) return;
            candidateQueryRef.current = queryUsed;
            setAuthorCandidates(Array.isArray(res.data) ? res.data : []);
            setShowAuthorDropdown(true);
          } catch (err) {
            if (requestId !== authorRequestIdRef.current) return;
            setAuthorError('Author search is unavailable. Try again.');
            setShowAuthorDropdown(true);
          } finally {
            if (requestId === authorRequestIdRef.current) setLoadingCandidates(false);
          }
        }, 300);
      }
      return;
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setShowAuthorDropdown(false);
    setShowSuggestions(false);
    if (searchMode !== 'authors' && showSuggestions && suggestionIndex >= 0 && suggestions[suggestionIndex]) {
      const chosen = suggestions[suggestionIndex]; setInputValue(chosen); triggerSearch(chosen); return;
    }
    if (searchMode === 'authors') {
      const q = inputValue.trim();
      if (q.length < 2) { setAuthorError('Enter at least two characters to find an author.'); setShowAuthorDropdown(true); return; }
      if (authorCandidates.length > 0 && candidateQueryRef.current === q) {
        if (authorCandidates.length === 1) onSelectAuthor?.(authorCandidates[0]);
        else setShowAuthorDropdown(true);
        return;
      }
      if (authorSearchTimerRef.current) clearTimeout(authorSearchTimerRef.current);
      const requestId = ++authorRequestIdRef.current;
      setAuthorError('');
      try {
        setLoadingCandidates(true);
        const res = await axios.get('/api/authors/search', { params: { q, limit: 6 } });
        if (requestId !== authorRequestIdRef.current) return;
        const matches = Array.isArray(res.data) ? res.data : [];
        if (matches.length === 1) {
          onSelectAuthor?.(matches[0]);
        } else {
          candidateQueryRef.current = q;
          setAuthorCandidates(matches);
          setShowAuthorDropdown(true);
        }
      } catch (err) {
        if (requestId === authorRequestIdRef.current) {
          setAuthorError('Author search is unavailable. Try again.');
          setShowAuthorDropdown(true);
        }
      } finally {
        if (requestId === authorRequestIdRef.current) setLoadingCandidates(false);
      }
      return;
    }
    triggerSearch(inputValue);
  };

  const handleClear = () => {
    setInputValue('');
    setAuthorError('');
    setShowSuggestions(false);
    authorRequestIdRef.current += 1;
    candidateQueryRef.current = '';
    setLoadingCandidates(false);
    setAuthorCandidates([]);
    setShowAuthorDropdown(false);
    if (searchMode !== 'authors') triggerSearch('');
  };

  const pubTypes = [
    { id: 'all', label: 'All' },
    { id: 'thesis', label: 'Theses' },
    { id: 'journal-article', label: 'Journal articles' },
    { id: 'conference-paper', label: 'Conference papers' },
    { id: 'preprint', label: 'Preprints' },
    { id: 'book', label: 'Books' },
  ];

  return (
    <div className="discovery-search border-b border-[#E2DFD8] dark:border-[#2A2824]">
      <div className="research-hero discover-reading-room text-white transition-colors">
      <div className="max-w-7xl mx-auto px-4 md:px-6 space-y-5">
        <div className="discover-reading-intro">
          <div>
            <p className="discover-index-label">The research catalogue</p>
            <h1 className="discovery-title font-serif-title">Find papers for <em>your next idea.</em></h1>
            <p className="text-sm md:text-base text-stone-200 mt-3 leading-relaxed">Search theses and scholarly publications by topic or author.</p>
          </div>
          <div className="discover-reading-image" aria-hidden="true">
            <img src={readingRoom} alt="" width="1000" height="1250" />
          </div>
        </div>
        <div className="flex flex-col-reverse md:flex-row md:items-center gap-2.5">
        {/* Prominent Search Form */}
        <div className="relative flex-1 min-w-0" ref={authorDropdownRef}>
          <form onSubmit={handleSubmit} className="relative flex items-center">
            <div className="relative w-full shadow-xs">
              <input
                type="text"
                aria-label={searchMode === 'authors' ? 'Search researchers' : 'Search research papers'}
                role={searchMode === 'authors' ? undefined : 'combobox'}
                aria-autocomplete={searchMode === 'authors' ? undefined : 'list'}
                aria-expanded={searchMode === 'authors' ? undefined : showSuggestions && suggestions.length > 0}
                aria-controls={showSuggestions && suggestions.length > 0 ? 'paper-search-suggestions' : undefined}
                aria-activedescendant={showSuggestions && suggestionIndex >= 0 ? `paper-suggestion-${suggestionIndex}` : undefined}
                onKeyDown={event => {
                  if (event.key === 'Escape') { setShowSuggestions(false); setSuggestionIndex(-1); setShowAuthorDropdown(false); }
                  if (showSuggestions && suggestions.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
                    event.preventDefault(); setSuggestionIndex(i => event.key === 'ArrowDown' ? (i + 1) % suggestions.length : (i <= 0 ? suggestions.length - 1 : i - 1));
                  }
                }}
                maxLength={300}
                value={inputValue}
                onChange={handleChange}
                onFocus={() => {
                  if (searchMode !== 'authors') setShowSuggestions(true);
                  if (searchMode === 'authors' && authorCandidates.length > 0) {
                    setShowAuthorDropdown(true);
                  }
                }}
                placeholder={
                  searchMode === 'authors'
                    ? 'Type a researcher’s name or ORCID'
                    : 'Search by title, topic, author, university or DOI'
                }
                className="w-full bg-[#FAF9F5] dark:bg-[#1C1A18] border-2 border-[#FAF9F5] dark:border-[#383530] hover:border-amber-300 dark:hover:border-[#FAF9F5] focus:border-amber-400 dark:focus:border-amber-400 px-4 py-2.5 pl-11 pr-28 text-sm md:text-base text-[#1C1B18] dark:text-[#FAF9F5] placeholder-[#8C887E] dark:placeholder-[#736E66] focus:outline-none rounded-xl transition font-sans"
              />

              <div className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none">
                {loadingTheses || loadingCandidates ? (
                  <Loader2 className="w-5 h-5 text-blue-600 dark:text-blue-400 animate-spin" />
                ) : (
                  <Search className="w-5 h-5 text-[#8C887E] dark:text-[#736E66]" />
                )}
              </div>

              {/* Clear & Submit Action Group */}
              <div className="absolute right-1.5 top-1.5 flex items-center gap-1.5">
                {inputValue && (
                  <button
                    type="button"
                    onClick={handleClear}
                    className="p-1.5 text-[#8C887E] hover:text-[#1C1B18] dark:text-[#736E66] dark:hover:text-[#FAF9F5] transition rounded-xl cursor-pointer"
                    title="Clear search query"
                    aria-label="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="submit"
                  className="bg-amber-400 hover:bg-amber-300 text-neutral-950 px-4 py-2 rounded-xl text-sm font-bold transition cursor-pointer shadow-2xs"
                >
                  Search
                </button>
              </div>
            </div>
          </form>
          {searchMode !== 'authors' && showSuggestions && suggestions.length > 0 && (
            <ul id="paper-search-suggestions" role="listbox" aria-label="Indexed paper title suggestions" className="absolute top-full left-0 right-0 mt-2 z-50 rounded-xl border bg-white dark:bg-[#201F1C] text-[#1C1B18] dark:text-white shadow-xl overflow-hidden">
              {suggestions.map((title, index) => <li key={title} id={`paper-suggestion-${index}`} role="option" aria-selected={suggestionIndex === index}>
                <button type="button" tabIndex={-1} onClick={() => { setInputValue(title); setShowSuggestions(false); triggerSearch(title); }} className={`block w-full text-left px-4 py-3 text-sm hover:bg-emerald-50 dark:hover:bg-emerald-950 ${suggestionIndex === index ? 'bg-emerald-50 dark:bg-emerald-950' : ''}`}>{title}</button>
              </li>)}
            </ul>
          )}

          {/* Author Candidates Autocomplete Dropdown */}
          {searchMode === 'authors' && showAuthorDropdown && (
            <div className="absolute left-0 right-0 top-full mt-2 bg-white dark:bg-[#1C1A18] border border-[#D5D1C7] dark:border-[#383530] rounded-xl shadow-xl z-50 overflow-hidden font-sans">
              <div className="bg-[#FAF9F5] dark:bg-[#181614] px-4 py-2 border-b border-[#E2DFD8] dark:border-[#2E2B26] text-xs font-mono-meta uppercase tracking-wider text-[#737067] dark:text-[#9E9A90] flex items-center justify-between">
                <span>Matching researchers ({authorCandidates.length})</span>
                <span className="text-[#2C6B3F] dark:text-emerald-400">Data from OpenAlex</span>
              </div>

              {authorCandidates.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#737067] dark:text-[#9E9A90] font-mono-meta">
                  {loadingCandidates ? 'Searching…' : 'No researcher found with that name.'}
                </div>
              ) : (
                <div className="divide-y divide-[#F2EFE8] dark:divide-[#2E2B26] max-h-80 overflow-y-auto">
                  {authorCandidates.map((cand) => (
                    <button
                      type="button"
                      key={cand.id}
                      onClick={() => {
                        if (onSelectAuthor) onSelectAuthor(cand);
                        setShowAuthorDropdown(false);
                      }}
                      className="w-full text-left p-3.5 hover:bg-[#FAF9F5] dark:hover:bg-[#24211D] cursor-pointer transition flex items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#1C1B18] dark:text-[#FAF9F5] font-serif-title text-base">
                            {cand.name}
                          </span>
                          {cand.orcid && (
                            <span className="bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 text-[11px] px-1.5 py-0.2 rounded-2xs font-mono-meta font-bold">
                              ORCID
                            </span>
                          )}
                        </div>

                        {cand.lastKnownInstitution && (
                          <div className="flex items-center gap-1.5 text-xs text-[#524F47] dark:text-[#B3AFA6]">
                            <Building2 className="w-3 h-3 text-amber-800 dark:text-amber-500" />
                            <span>{cand.lastKnownInstitution.name}</span>
                            {cand.lastKnownInstitution.countryCode && (
                              <span className="font-mono-meta text-[11px] text-[#737067] dark:text-[#9E9A90]">
                                [{cand.lastKnownInstitution.countryCode}]
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="text-right font-mono-meta text-xs shrink-0 text-[#605D55] dark:text-[#B3AFA6]">
                        <div className="text-[#2C6B3F] dark:text-emerald-400 font-bold">
                          ★ {cand.citationCount ? cand.citationCount.toLocaleString() : '0'} citations
                        </div>
                        <div className="text-[11px] text-[#8C887E] dark:text-[#736E66]">
                          {cand.worksCount || 0} works {cand.hIndex ? `· h-index: ${cand.hIndex}` : ''}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

          {/* Papers or people */}
          <div className="flex items-center bg-[#2A2824] dark:bg-[#1C1A18] p-1 rounded-xl border border-[#47433C] dark:border-[#383530] text-xs shrink-0 self-start md:self-auto">
            <button
              type="button"
              onClick={() => {
                if (searchMode !== 'authors') return;
                ++authorRequestIdRef.current;
                clearTimeout(authorSearchTimerRef.current);
                setLoadingCandidates(false);
                setInputValue(searchQuery);
                setShowAuthorDropdown(false);
                onChangeSearchMode?.('publications');
              }}
              aria-pressed={searchMode === 'publications'}
              className={`px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer font-bold ${
                searchMode === 'publications'
                  ? 'bg-[#FAF9F5] text-[#1C1B18] shadow-2xs'
                  : 'text-[#B3AFA6] dark:text-[#9E9A90] hover:text-[#FAF9F5]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Papers</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (searchMode === 'authors') return;
                setInputValue('');
                setShowSuggestions(false);
                setShowAuthorDropdown(false);
                setAuthorCandidates([]);
                setAuthorError('');
                onChangeSearchMode?.('authors');
              }}
              aria-pressed={searchMode === 'authors'}
              className={`px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer font-bold ${
                searchMode === 'authors'
                  ? 'bg-[#FAF9F5] text-[#1C1B18] shadow-2xs'
                  : 'text-[#B3AFA6] dark:text-[#9E9A90] hover:text-[#FAF9F5]'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Authors</span>
            </button>
          </div>
        </div>

        {searchMode === 'authors' && (
          <p className="text-xs font-mono-meta text-[#B3AFA6] dark:text-[#9E9A90]">
            Type a researcher&apos;s name or ORCID and pick a match to open their profile. Switch back to <strong>Papers</strong> to search papers.
          </p>
        )}

        {onFollowSearch && inputValue.trim() && searchMode !== 'authors' && <button type="button" onClick={() => onFollowSearch(inputValue.trim())} className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-emerald-300/40 bg-white/10 text-emerald-100 text-sm hover:bg-white/20 cursor-pointer"><Bell size={15} />Follow this search<span className="text-xs text-emerald-200/80">Get new-paper alerts</span></button>}
        {onOpenTopicCheck && searchMode !== 'authors' && (
          <button
            type="button"
            onClick={() => onOpenTopicCheck(inputValue.trim())}
            className="group inline-flex items-center gap-2 text-left text-xs text-[#D9D5CC] dark:text-[#B3AFA6] hover:text-white cursor-pointer"
          >
            <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-indigo-500 text-white shrink-0">
              <Lightbulb className="w-3 h-3" />
            </span>
            <span>
              Planning a thesis? <span className="underline decoration-indigo-400 underline-offset-4">Check whether your idea has already been done</span>
            </span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" />
          </button>
        )}
      </div>
      </div>

      {/* Quick filters on a light strip under the band */}
      <div className="bg-white dark:bg-[#151413] dark:border-t dark:border-[#24221F] py-3 transition-colors">
      <div className="max-w-7xl mx-auto px-4 md:px-6">
        {/* Publication Type Filters & Quick Switches Row */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs">
          <label className="flex items-center gap-3 text-sm text-[#524F47] dark:text-[#B3AFA6]">
            <span>Looking for</span>
            <select aria-label="Publication type" value={selectedPublicationType}
              onChange={(e) => onChangePublicationType?.(e.target.value)}
              className="bg-[#FAF9F5] dark:bg-[#1C1A18] border border-[#D5D1C7] dark:border-[#383530] rounded-xl px-3 py-2 text-sm cursor-pointer">
              {pubTypes.map((type) => <option key={type.id} value={type.id}>{type.id === 'all' ? 'All publications' : type.label}</option>)}
            </select>
          </label>

          {/* Secondary Quick Toggles & Controls */}
          <div className="flex items-center gap-3 text-xs text-[#524F47] dark:text-[#B3AFA6] flex-wrap">
            <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={hasCodeOnly} onChange={e => onToggleHasCodeOnly?.(e.target.checked)} />Has code</label>
            <label className="flex items-center gap-1.5 cursor-pointer" title="Requires a linked dataset explicitly marked open in the metadata. Unknown access is excluded; verify the repository license."><input type="checkbox" checked={hasDatasetOnly} onChange={e => onToggleHasDatasetOnly?.(e.target.checked)} />Has open dataset</label>
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hasPdfOnly}
                onChange={(e) => onToggleHasPdfOnly && onToggleHasPdfOnly(e.target.checked)}
                className="rounded-none border-[#D5D1C7] dark:border-[#47433C] text-[#1C1B18] focus:ring-0 cursor-pointer"
              />
              <span className="flex items-center gap-1">
                <FileText className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                <span>Has a PDF</span>
              </span>
            </label>

            <span className="text-[#D5D1C7] dark:text-[#383530]">•</span>

            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={isOpenAccessOnly}
                onChange={(e) => onToggleIsOpenAccessOnly && onToggleIsOpenAccessOnly(e.target.checked)}
                className="rounded-none border-[#D5D1C7] dark:border-[#47433C] text-[#1C1B18] focus:ring-0 cursor-pointer"
              />
              <span>Open access</span>
            </label>

            <button
              type="button"
              onClick={onToggleFilterDrawer}
              aria-controls="discover-filters"
              aria-expanded={filtersOpen}
              className={`px-3 py-2 rounded-xl transition flex items-center gap-1.5 cursor-pointer font-bold ${
                activeFilterCount > 0
                  ? 'bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-300'
                  : 'bg-[#FAF9F5] hover:bg-[#F2EFE8] dark:bg-[#1C1A18] dark:hover:bg-[#252320] border border-[#D5D1C7] dark:border-[#383530] text-[#1C1B18] dark:text-[#FAF9F5]'
              }`}
              title="Filter by Discipline, University, Country, Year, and Citations"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#737067] dark:text-[#9E9A90]" />
              <span>{filtersOpen ? 'Hide filters' : 'More filters'}</span>
              {activeFilterCount > 0 && (
                <span className="bg-[#1C1B18] dark:bg-[#FAF9F5] text-white dark:text-[#1C1B18] text-[11px] px-1.5 py-0.2 rounded-2xs font-bold font-mono-meta">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {onOpenCoverage && (
              <>
                <span className="text-[#D5D1C7] dark:text-[#383530] hidden sm:inline">•</span>
                <button
                  type="button"
                  onClick={onOpenCoverage}
                  className="hidden sm:inline-flex px-2 py-1 rounded-xl bg-[#FAF9F5] hover:bg-[#F2EFE8] dark:bg-[#1C1A18] dark:hover:bg-[#252320] border border-[#D5D1C7] dark:border-[#383530] text-[#524F47] dark:text-[#B3AFA6] hover:text-[#1C1B18] dark:hover:text-[#FAF9F5] transition items-center gap-1.5 cursor-pointer"
                  title="Which sources are searched, and what they cover"
                >
                  <Globe className="w-3.5 h-3.5 text-[#737067] dark:text-[#9E9A90]" />
                  <span>Sources</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
