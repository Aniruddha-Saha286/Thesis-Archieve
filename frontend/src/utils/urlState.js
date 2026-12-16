
export const VIEWS = ['discover', 'datasets', 'topic', 'library', 'radar'];
export const SORTS = ['relevance', 'citations', 'newest'];
export const PUBLICATION_TYPES = ['all', 'thesis', 'journal-article', 'conference-paper', 'preprint', 'book'];

export const DEFAULT_URL_STATE = Object.freeze({
  view: 'discover',
  q: '',
  venue: '',
  type: 'all',
  sort: 'relevance',
  subjectId: '', category: 'All Disciplines', fieldId: '', fieldName: '', publisher: '',
  institution: null, institutionMode: 'affiliation', countries: [], author: null, citations: '', academicOnly: true,
  code: false, data: false, degree: "", program: "",
  pdf: false,
  oa: false,
  from: '',
  to: '',
  paper: '',
  doi: '',
});

function cleanYear(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}$/.test(text)) return '';
  const year = Number(text);
  const maxYear = new Date().getFullYear() + 5;
  return year >= 1800 && year <= maxYear ? String(year) : '';
}

function cleanText(value, max) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function cleanId(value) {
  const id = cleanText(value, 200).split('/').pop();
  return /^[a-zA-Z0-9_-]{2,50}$/.test(id) ? id : '';
}

export function parseUrlState(search) {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const view = params.get('view');
  const type = params.get('type');
  const sort = params.get('sort');
  const institutionId = cleanId(params.get('institution'));
  const institutionName = cleanText(params.get('institutionName'), 200);
  const authorId = cleanId(params.get('author'));
  const citations = params.get('citations') || '';

  const rawFrom = cleanYear(params.get('from'));
  const rawTo = cleanYear(params.get('to'));
  const [from, to] = rawFrom && rawTo && Number(rawFrom) > Number(rawTo) ? [rawTo, rawFrom] : [rawFrom, rawTo];

  return {
    view: VIEWS.includes(view) ? view : DEFAULT_URL_STATE.view,
    q: cleanText(params.get('q'), 300),
    datasetQuery: cleanText(params.get('dq'), 300),
    radar: {
      query: cleanText(params.get('rq'), 150),
      venue: ['cvpr','iccv','eccv','wacv','iclr','neurips','jmlr','arxiv'].includes(params.get('rv')) ? params.get('rv') : '',
      range: ['7','30','90','year','all'].includes(params.get('rr')) ? params.get('rr') : 'all',
      mode: params.get('rm') === 'activity' ? 'activity' : 'publication',
      provider: ['CVF','JMLR','OpenReview','DBLP','arXiv'].includes(params.get('rp')) ? params.get('rp') : '',
      year: cleanYear(params.get('ry')),
    },
    venue: ['cvpr','iccv','eccv','wacv','iclr','neurips','jmlr','arxiv'].includes(params.get('venue')) ? params.get('venue') : '',
    type: PUBLICATION_TYPES.includes(type) ? type : DEFAULT_URL_STATE.type,
    sort: SORTS.includes(sort) ? sort : DEFAULT_URL_STATE.sort,
    subjectId: cleanId(params.get('subject')).toLowerCase(),
    category: cleanText(params.get('category'), 100) || 'All Disciplines',
    fieldId: /^\d{1,10}$/.test(params.get('field') || '') ? params.get('field') : '',
    fieldName: cleanText(params.get('fieldName'), 100),
    publisher: cleanText(params.get('publisher'), 200),
    institution: institutionId || institutionName ? { ...(institutionId ? { id: institutionId } : {}), name: institutionName || institutionId, ...(/^[A-Z]{2}$/.test(params.get('institutionCountry') || '') ? { countryCode: params.get('institutionCountry') } : {}) } : null,
    institutionMode: params.get('institutionMode') === 'awarding' ? 'awarding' : 'affiliation',
    countries: [...new Set((params.get('countries') || '').toUpperCase().split(',').filter(code => /^[A-Z]{2}$/.test(code)))].sort(),
    author: authorId ? { id: authorId, name: cleanText(params.get('authorName'), 200) || authorId } : null,
    citations: /^\d{1,7}$/.test(citations) && Number(citations) > 0 && Number(citations) <= 1000000 ? String(Number(citations)) : '',
    academicOnly: params.get('academic') !== '0',
    code: params.get('code') === '1', data: params.get('data') === '1',
    degree: ['bsc','msc','phd'].includes(params.get('degree')) ? params.get('degree') : '',
    program: ['cse','eee','business','pharmacy'].includes(params.get('program')) ? params.get('program') : '',
    pdf: params.get('pdf') === '1',
    oa: params.get('oa') === '1',
    from,
    to,
    paper: cleanText(params.get('paper'), 200),
    doi: cleanText(params.get('doi'), 200),
  };
}

export function buildUrl(state, pathname = '/') {
  const s = { ...DEFAULT_URL_STATE, ...(state || {}) };
  const params = new URLSearchParams();

  if (s.view && s.view !== 'discover' && VIEWS.includes(s.view)) params.set('view', s.view);
  if (s.view === 'datasets' && s.datasetQuery) params.set('dq', s.datasetQuery);
  if (s.view === 'radar' && s.radar) {
    for (const [key, value] of Object.entries({ rq: s.radar.query, rv: s.radar.venue, rr: s.radar.range, rm: s.radar.mode, rp: s.radar.provider, ry: s.radar.year })) {
      if (value) params.set(key, value);
    }
  }

  if (!s.view || s.view === 'discover') {
    if (s.q) params.set('q', s.q);
    if (s.venue) params.set('venue', s.venue);
    if (s.type && s.type !== 'all') params.set('type', s.type);
    if (s.sort && s.sort !== 'relevance') params.set('sort', s.sort);
    for (const [key, value] of Object.entries({ subject: s.subjectId, category: s.category !== 'All Disciplines' ? s.category : '', field: s.fieldId, fieldName: s.fieldName, publisher: s.publisher, institution: s.institution?.id, institutionName: s.institution?.name, institutionCountry: s.institution?.countryCode, author: s.author?.id, authorName: s.author?.name, citations: s.citations })) {
      if (value) params.set(key, String(value));
    }
    if (s.institutionMode === 'awarding') params.set('institutionMode', 'awarding');
    if (s.countries?.length) params.set('countries', [...new Set(s.countries)].sort().join(','));
    if (s.academicOnly === false) params.set('academic', '0');
    if (s.code) params.set('code', '1'); if (s.data) params.set('data', '1');
    if (['bsc','msc','phd'].includes(s.degree)) params.set('degree', s.degree);
    if (['cse','eee','business','pharmacy'].includes(s.program)) params.set('program', s.program);
    if (s.pdf) params.set('pdf', '1');
    if (s.oa) params.set('oa', '1');
    if (s.from) params.set('from', s.from);
    if (s.to) params.set('to', s.to);
  }

  if (s.paper) {
    params.set('paper', s.paper);
    if (s.doi) params.set('doi', s.doi);
  }

  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function paperParams(paper) {
  if (!paper) return { paper: '', doi: '' };
  const id = String(paper._id || paper.id || '').trim();
  const rawFrom = cleanYear(params.get('from'));
  const rawTo = cleanYear(params.get('to'));
  const [from, to] = rawFrom && rawTo && Number(rawFrom) > Number(rawTo) ? [rawTo, rawFrom] : [rawFrom, rawTo];

  return { paper: id.slice(0, 200), doi: paper.doi ? String(paper.doi).trim().slice(0, 200) : '' };
}

export function isArchiveId(id) {
  return /^[a-f0-9]{24}$/i.test(String(id || ''));
}

const SNAPSHOT_PREFIX = 'tta:paper:';

export function rememberPaper(storage, paper) {
  const { paper: id } = paperParams(paper);
  if (!storage || !id) return;
  try {
    storage.setItem(SNAPSHOT_PREFIX + id, JSON.stringify(paper));
  } catch {
  }
}

export function recallPaper(storage, id) {
  if (!storage || !id) return null;
  try {
    const raw = storage.getItem(SNAPSHOT_PREFIX + id);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && parsed.title ? parsed : null;
  } catch {
    return null;
  }
}

const CONTEXT_PREFIX = 'tta:search:';

function contextKey(query) {
  return CONTEXT_PREFIX + String(query || '').trim().toLowerCase().slice(0, 300);
}

export function rememberSearchContext(storage, query, contextId) {
  if (!storage || !contextId || !String(query || '').trim()) return;
  try {
    storage.setItem(contextKey(query), String(contextId));
  } catch {
  }
}

export function recallSearchContext(storage, query) {
  if (!storage || !String(query || '').trim()) return null;
  try {
    const value = storage.getItem(contextKey(query));
    return value && value.length <= 200 ? value : null;
  } catch {
    return null;
  }
}
