const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Thesis = require('../models/Thesis');
const Report = require('../models/Report');
const TrialGrant = require('../models/TrialGrant');
const User = require('../models/User');
const Notification = require('../models/Notification');
const AuditEvent = require('../models/AuditEvent');
const { authenticateToken, requireApproved, requireAdmin } = require('../middleware/auth');
const { requirePermission, PERMISSIONS } = require('../middleware/rbac');
const { orchestrateScholarlySearch } = require('../services/searchOrchestrator');
const { validateAndGetSession, normalizePublicationType } = require('../services/searchSessionManager');
const { parseAndValidateThesisQuery } = require('../services/queryParser');
const { generateApaCitation, generateBibtex, generateRis } = require('../services/citationGenerator');
const { createNormalizedRecord } = require('../services/scholarlyRecord');
const { enrichPaperDatasets, searchGlobalDatasets } = require('../services/datasetDiscoveryService');
const { getEffectiveEntitlements } = require('../services/entitlementService');
const { getDhakaDateString } = require('../utils/dhakaDate');
const {
  emitThesisCreated,
  emitThesisUpdated,
  emitThesisModerated,
  emitThesisDeleted,
  emitThesisPinned,
  emitToAdmins,
  emitAdminNotification,
  emitToUser,
} = require('../socket');
const {
  reserveUsage,
  releaseReservedCredit,
  createSearchContextId,
  isAlreadyBilled,
} = require('../services/usageReservationService');
const { summaryGenerationLimiter, fullTextLimiter, openAccessFinderLimiter, publicationReportLimiter } = require('../middleware/rateLimit');
const { isPublicPublication, canReadPublication } = require('../utils/publicationAccess');
const { readPaperFullText } = require('../services/fullTextService');
const { findOpenAccessPdf } = require('../services/openAccessFinder');
const { fullTextMessage, isRetryableFullTextReason } = require('../utils/fullTextMessages');
const thesisFileStorage = require('../services/thesisFileStorage');
const emailService = require('../services/emailService');
const { normalizeReportIssueType } = require('../utils/reportIssueType');
const { getOrGeneratePaperSummary } = require('../services/paperSummaryService');
const {
  isValidDatasetRepositoryUrl,
  isValidCodeRepositoryUrl,
  isValidDocumentUrl,
} = require('../utils/urlValidator');

router.get('/', authenticateToken, requireApproved, async (req, res) => {
  let reservedCredit = false;

  try {
    const queryValidation = parseAndValidateThesisQuery(req.query);
    if (!queryValidation.valid) {
      return res.status(queryValidation.status).json({
        message: queryValidation.message,
        code: queryValidation.code,
      });
    }

    const {
      searchTerm,
      sortOrder,
      page: cleanPage,
      limit: cleanLimit,
      filters,
      sessionId: cleanSessionId,
      searchContextId: cleanContextId,
      isSearchInquiry,
    } = queryValidation;

    const scope = String(req.user._id);
    const existingSessionValidation = await validateAndGetSession(cleanSessionId, scope, searchTerm, filters, sortOrder);
    const hasValidSession = existingSessionValidation.valid;

    const todayDhaka = getDhakaDateString(new Date());
    const entitlements = await getEffectiveEntitlements(req.user._id);
    const canAccessDataset = Boolean(entitlements.quotas.canAccessPaperDatasets);
    const searchLimit = entitlements.quotas.dailySearchLimit;

    const effectiveContextId = cleanContextId || (hasValidSession ? cleanSessionId : createSearchContextId());

    const alreadyBilledForContext = isAlreadyBilled(scope, 'search', effectiveContextId, todayDhaka);
    const isBillableAction = Boolean(isSearchInquiry && !hasValidSession && cleanPage === 1 && !alreadyBilledForContext);

    let searchQuota;

    if (isBillableAction) {
      const reservation = await reserveUsage({
        user: req.user,
        scope,
        metric: 'search',
        idempotencyKey: effectiveContextId,
        limit: searchLimit,
        dateStr: todayDhaka,
      });

      if (!reservation.allowed) {
        return res.status(403).json({
          message: `Daily search limit reached. You have completed ${searchLimit}/${searchLimit} searches today on the ${entitlements.label}. Upgrade to Premium for unlimited daily searches.`,
          code: 'SEARCH_QUOTA_EXCEEDED',
          limit: searchLimit,
          used: reservation.used,
          remaining: 0,
          plan: entitlements.plan,
          resetsAt: 'Midnight 00:00 (Asia/Dhaka)',
        });
      }

      reservedCredit = reservation.billed;

      searchQuota = {
        limit: searchLimit === null ? 'unlimited' : searchLimit,
        used: reservation.count,
        remaining: reservation.remaining,
        plan: entitlements.plan,
        resetsAt: 'Midnight 00:00 (Asia/Dhaka)',
      };
    } else {
      const currentUsed = req.user.dailySearchUsage?.date === todayDhaka ? req.user.dailySearchUsage.count || 0 : 0;

      searchQuota = {
        limit: searchLimit === null ? 'unlimited' : searchLimit,
        used: currentUsed,
        remaining: searchLimit !== null ? Math.max(0, searchLimit - currentUsed) : 'unlimited',
        plan: entitlements.plan,
        resetsAt: 'Midnight 00:00 (Asia/Dhaka)',
      };
    }

    let searchResult;
    try {
      searchResult = await orchestrateScholarlySearch({
        query: searchTerm,
        page: cleanPage,
        limit: cleanLimit,
        filters,
        sort: sortOrder,
        sessionId: hasValidSession ? cleanSessionId : null,
        scope,
      });
    } catch (searchErr) {
      if (reservedCredit) {
        await releaseReservedCredit({
          user: req.user,
          scope,
          metric: 'search',
          idempotencyKey: effectiveContextId,
          dateStr: todayDhaka,
        });
      }
      throw searchErr;
    }

    if (searchResult && searchResult.totalTechnicalFailure && reservedCredit) {
      await releaseReservedCredit({
        user: req.user,
        scope,
        metric: 'search',
        idempotencyKey: effectiveContextId,
        dateStr: todayDhaka,
      });
      searchQuota.used = Math.max(0, searchQuota.used - 1);
      if (searchQuota.remaining !== 'unlimited') {
        searchQuota.remaining = Math.min(searchLimit, searchQuota.remaining + 1);
      }
    }

    if (Array.isArray(searchResult.records)) {
      searchResult.records = searchResult.records.map((r) => {
        const hasDataset = Boolean(r.datasetUrl);
        return {
          ...r,
          hasDataset,
          isDatasetLocked: !canAccessDataset && hasDataset,
          datasetUrl: canAccessDataset ? r.datasetUrl : null,
        };
      });

      if (filters.hasPdf) {
        searchResult.records = searchResult.records.filter((r) =>
          Boolean(r.isDirectPdf || (r.pdfUrl && (r.pdfUrl.endsWith('.pdf') || r.pdfUrl.includes('/pdf/') || r.pdfUrl.includes('pmc.ncbi.nlm.nih.gov') || r.pdfUrl.includes('/servlets/purl'))))
        );
        if (searchResult.pagination) {
          searchResult.pagination.returnedCount = searchResult.records.length;
        }
        searchResult.totalReturned = searchResult.records.length;
      }
    }

    searchResult.searchQuota = searchQuota;
    searchResult.searchContextId = effectiveContextId;

    return res.json(searchResult);
  } catch (err) {
    console.error('Thesis search error:', err);
    return res.status(500).json({ message: 'Scholarly discovery service encountered an error.' });
  }
});

router.get('/publishers/list', authenticateToken, requireApproved, async (req, res) => {
  try {
    const publishersFromDb = await Thesis.aggregate([
      { $match: { status: 'approved' } },
      { $group: { _id: '$publisher', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);

    const majorPublishers = [
      { name: 'arXiv Open Access / Cornell University', count: null },
      { name: 'PubMed Central / Europe PMC Open Science', count: null },
      { name: 'HAL Open Science / CNRS European Archive', count: null },
      { name: 'DOAJ Open Access Directory', count: null },
      { name: 'Springer Nature Open', count: null },
      { name: 'Elsevier / ScienceDirect Open', count: null },
      { name: 'Oxford University Press', count: null },
      { name: 'Cambridge University Press', count: null },
      { name: 'IEEE Computer Society', count: null },
      { name: 'Wiley Open Access', count: null },
    ];

    const list = publishersFromDb
      .filter((p) => p._id && p._id.trim())
      .map((p) => ({ name: p._id, count: p.count }));

    for (const pub of majorPublishers) {
      if (!list.some((item) => item.name.toLowerCase() === pub.name.toLowerCase())) {
        list.push(pub);
      }
    }

    return res.json(list);
  } catch (err) {
    console.error('[routes/thesis.js] Failed to load publisher list:', err);
    return res.status(500).json({ message: 'Failed to load publisher list.' });
  }
});

router.get('/:id', authenticateToken, requireApproved, async (req, res) => {
  try {
    const { id } = req.params;

    if (mongoose.Types.ObjectId.isValid(id)) {
      const doc = await Thesis.findById(id).lean();
      if (!canReadPublication(req.user, doc)) {
        return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
      }

      const directPdf = doc.pdfUrl && doc.pdfUrl.trim() ? doc.pdfUrl.trim() : null;
      const isDirectPdf = Boolean(directPdf && (doc.isDirectPdf || directPdf.includes('/pdf') || directPdf.endsWith('.pdf')));

      const sourceUrl = doc.sourceUrl && String(doc.sourceUrl).trim() ? String(doc.sourceUrl).trim() : null;

      const record = createNormalizedRecord({
        id: String(doc._id),
        doi: doc.doi || null,
        title: doc.title,
        author: doc.author,
        authors: doc.authors && doc.authors.length > 0 ? doc.authors : [{ name: doc.author, affiliation: doc.university || null }],
        abstract: doc.abstract,
        publicationType: doc.publicationType || 'thesis',
        degreeType: doc.degreeType || null,
        advisor: doc.advisor || null,
        department: doc.department || null,
        origin: doc.origin || 'deposit',
        sourceRepositoryName: doc.sourceRepositoryName || null,
        sourceUrl: sourceUrl,
        sourceRights: doc.sourceRights || null,
        fullTextLocations: sourceUrl ? [{ type: 'landing', url: sourceUrl, source: doc.sourceRepositoryName || 'Original repository', isDirectPdf: false }] : undefined,
        isPeerReviewed: doc.publicationType === 'journal-article' || doc.publicationType === 'conference-paper',
        publishedYear: doc.publishedYear,
        venue: doc.university ? `${doc.university} • ${doc.department}` : doc.publisher,
        publisher: doc.publisher || doc.university || 'The Thesis Archive',
        isOpenAccess: doc.isOpenAccess !== false,
        license: doc.license || null,
        pdfUrl: isDirectPdf ? directPdf : null,
        isDirectPdf: isDirectPdf,
        fullTextUrl: directPdf || sourceUrl,
        isRetracted: doc.isRetracted || false,
        datasetUrl: doc.datasetUrl || null,
        isOpenDataset: doc.isOpenDataset === true,
        codeUrl: doc.codeUrl || null,
        catalogId: doc.catalogId,
        upvotes: doc.upvotes || 0,
        isPinned: doc.isPinned || false,
        isSample: doc.isSample || false,
        source: doc.origin === 'harvest' && doc.sourceRepositoryName ? doc.sourceRepositoryName : (doc.source || 'Local Archive'),
      });

      let canAccessDataset = false;
      if (req.user) {
        const entitlements = await getEffectiveEntitlements(req.user._id);
        canAccessDataset = Boolean(entitlements.quotas.canAccessPaperDatasets);
      }
      record.hasDataset = Boolean(doc.datasetUrl);
      record.isDatasetLocked = !canAccessDataset && record.hasDataset;
      if (!canAccessDataset) {
        record.datasetUrl = null;
      }

      return res.json(record);
    }

    return res.status(404).json({ message: 'External provider record. Details provided via search index.' });
  } catch (err) {
    console.error('[routes/thesis.js] Error retrieving record:', err);
    return res.status(500).json({ message: 'Error retrieving record.' });
  }
});

router.get('/:id/datasets', authenticateToken, requireApproved, async (req, res) => {
  try {
    const entitlements = await getEffectiveEntitlements(req.user._id);
    if (!entitlements.quotas.canAccessPaperDatasets) {
      return res.status(403).json({
        message: 'Direct dataset access for publications is a Premium feature. The Standard Academic plan does not include dataset access. Upgrade to Premium or activate your 7-day free trial for uninhibited dataset access.',
        code: 'FEATURE_LOCKED',
        feature: 'datasets',
        plan: entitlements.plan,
      });
    }

    if (entitlements.trialId && entitlements.quotas.dailyDatasetLookupLimit !== null) {
      const limit = entitlements.quotas.dailyDatasetLookupLimit;
      const used = entitlements.usage.dailyDatasetLookupsUsed || 0;
      if (used >= limit) {
        return res.status(429).json({
          message: `You have reached your daily trial limit of ${limit} dataset lookups. Quota resets at midnight Asia/Dhaka. Upgrade to Premium for unlimited dataset discovery.`,
          code: 'DAILY_DATASET_LIMIT_REACHED',
          datasetQuota: {
            limit,
            used,
            remaining: 0,
            resetsAt: 'Midnight 00:00 (Asia/Dhaka)',
          },
        });
      }
    }

    const { id } = req.params;
    let doi = null;
    let title = '';
    let explicitDatasetUrl = null;
    let explicitDatasetFormat = null;
    let explicitDatasetSize = null;

    if (mongoose.Types.ObjectId.isValid(id)) {
      const doc = await Thesis.findById(id).lean();
      if (doc) {
        if (!canReadPublication(req.user, doc)) {
          return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
        }

        doi = doc.doi || null;
        title = doc.title || '';
        explicitDatasetUrl = doc.datasetUrl || null;
        explicitDatasetFormat = doc.datasetFormat || null;
        explicitDatasetSize = doc.datasetSize || null;
      } else {
        doi = req.query.doi || null;
        title = req.query.title || '';
      }
    } else {
      doi = req.query.doi || null;
      title = req.query.title || '';
      explicitDatasetUrl = null;
      explicitDatasetFormat = null;
      explicitDatasetSize = null;
    }

    const enrichment = await enrichPaperDatasets({
      paperId: id,
      doi,
      title,
      explicitDatasetUrl,
      explicitDatasetFormat,
      explicitDatasetSize,
    });

    if (enrichment.hasOutage && enrichment.totalCount === 0) {
      return res.status(503).json({
        message: 'The dataset sources could not be reached just now. Please try again in a few moments.',
        code: 'DATASET_PROVIDERS_UNAVAILABLE',
        providerErrors: enrichment.providerErrors,
      });
    }

    let datasetQuota = {
      limit: null,
      unlimited: true,
      used: 0,
      remaining: null,
    };

    if (entitlements.trialId && entitlements.quotas.dailyDatasetLookupLimit !== null) {
      const todayDhaka = getDhakaDateString(new Date());
      const trial = await TrialGrant.findById(entitlements.trialId);
      let newCount = 1;
      if (trial) {
        if (trial.dailyDatasetLookups && trial.dailyDatasetLookups.date === todayDhaka) {
          trial.dailyDatasetLookups.count = (trial.dailyDatasetLookups.count || 0) + 1;
        } else {
          trial.dailyDatasetLookups = { date: todayDhaka, count: 1 };
        }
        await trial.save();
        newCount = trial.dailyDatasetLookups.count;
      }
      const limit = entitlements.quotas.dailyDatasetLookupLimit;
      datasetQuota = {
        limit,
        used: newCount,
        remaining: Math.max(0, limit - newCount),
        resetsAt: 'Midnight 00:00 (Asia/Dhaka)',
      };
    }

    enrichment.datasetQuota = datasetQuota;
    return res.json(enrichment);
  } catch (err) {
    console.error('Error enriching paper datasets:', err);
    return res.status(500).json({ message: 'Failed to discover datasets for this paper.' });
  }
});

router.post('/:id/summary', authenticateToken, requireApproved, summaryGenerationLimiter, async (req, res) => {
  try {
    const isEnabled = process.env.PAPER_SUMMARIZER_ENABLED !== 'false';
    if (!isEnabled) {
      return res.status(200).json({
        enabled: false,
        message: 'Quick Summary is currently disabled by administrator configuration.',
      });
    }

    const entitlements = await getEffectiveEntitlements(req.user._id);
    if (!entitlements || !entitlements.quotas || entitlements.quotas.canUsePaperSummarizer === false || entitlements.quotas.dailySummaryGenerationLimit === 0 || entitlements.plan === 'free') {
      return res.status(403).json({
        enabled: true,
        error: true,
        code: 'FEATURE_LOCKED',
        feature: 'paper_summary',
        message: 'Quick Summary is included in the 7-day trial and in Premium. It is not part of the free plan.',
      });
    }

    const { id } = req.params;
    const { language = 'en', forceRefresh = false, paper: inputPaper } = req.body || {};

    let paper = inputPaper || null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      const localDoc = await Thesis.findById(id).lean();
      if (localDoc) {
        if (!canReadPublication(req.user, localDoc)) {
          return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
        }
        paper = {
          ...(paper || {}),
          ...localDoc,
        };
      }
    }

    if (!paper) {
      paper = {
        _id: id,
        id,
        title: req.body?.title || req.query?.title || '',
        abstract: req.body?.abstract || req.query?.abstract || '',
        doi: req.body?.doi || req.query?.doi || '',
        pdfUrl: req.body?.pdfUrl || req.query?.pdfUrl || '',
      };
    }

    const scope = String(req.user._id);
    const summaryResult = await getOrGeneratePaperSummary({
      paper,
      user: req.user,
      scope,
      entitlements,
      language: language === 'bn' ? 'bn' : 'en',
      forceRefresh: Boolean(forceRefresh),
      analysisMode: req.body?.analysisMode === 'ai' ? 'ai' : 'extractive',
    });

    if (summaryResult.error) {
      return res.status(summaryResult.statusCode || 500).json(summaryResult);
    }

    if (summaryResult.quotaExceeded) {
      return res.status(429).json(summaryResult);
    }

    return res.json(summaryResult);
  } catch (err) {
    console.error('Error generating paper summary:', err);
    return res.status(500).json({
      message: 'Failed to generate summary for this publication.',
      code: 'SUMMARY_GENERATION_FAILED',
    });
  }
});

router.get('/:id/summary', authenticateToken, requireApproved, summaryGenerationLimiter, async (req, res) => {
  try {
    const isEnabled = process.env.PAPER_SUMMARIZER_ENABLED !== 'false';
    if (!isEnabled) {
      return res.status(200).json({
        enabled: false,
        message: 'Quick Summary is currently disabled by administrator configuration.',
      });
    }

    const entitlements = await getEffectiveEntitlements(req.user._id);
    if (!entitlements || !entitlements.quotas || entitlements.quotas.canUsePaperSummarizer === false || entitlements.quotas.dailySummaryGenerationLimit === 0 || entitlements.plan === 'free') {
      return res.status(403).json({
        enabled: true,
        error: true,
        code: 'FEATURE_LOCKED',
        feature: 'paper_summary',
        message: 'Quick Summary is included in the 7-day trial and in Premium. It is not part of the free plan.',
      });
    }

    const { id } = req.params;
    const language = req.query.language === 'bn' ? 'bn' : 'en';
    const forceRefresh = req.query.forceRefresh === 'true';

    let paper = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      const doc = await Thesis.findById(id).lean();
      if (doc) {
        if (!canReadPublication(req.user, doc)) {
          return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
        }
        paper = doc;
      }
    }

    if (!paper) {
      paper = {
        _id: id,
        id,
        title: req.query.title || '',
        abstract: req.query.abstract || '',
        doi: req.query.doi || '',
        pdfUrl: req.query.pdfUrl || '',
      };
    }

    const scope = String(req.user._id);
    const summaryResult = await getOrGeneratePaperSummary({
      paper,
      user: req.user,
      scope,
      entitlements,
      language,
      forceRefresh,
      analysisMode: req.query.analysisMode === 'ai' ? 'ai' : 'extractive',
    });

    if (summaryResult.error) {
      return res.status(summaryResult.statusCode || 500).json(summaryResult);
    }

    if (summaryResult.quotaExceeded) {
      return res.status(429).json(summaryResult);
    }

    return res.json(summaryResult);
  } catch (err) {
    console.error('Error fetching paper summary:', err);
    return res.status(500).json({
      message: 'Failed to generate summary for this publication.',
      code: 'SUMMARY_GENERATION_FAILED',
    });
  }
});

router.get('/open-access/find', authenticateToken, requireApproved, openAccessFinderLimiter, async (req, res) => {
  try {
    const doi = String(req.query.doi || '').trim().slice(0, 300);
    if (!doi) {
      return res.status(400).json({ found: false, reason: 'invalid_doi', message: 'This paper has no DOI, so a free copy cannot be looked up.' });
    }

    const result = await findOpenAccessPdf({ doi });
    if (result.found) {
      return res.json(result);
    }

    const messages = {
      not_configured: 'The free-PDF finder is not switched on for this site yet.',
      invalid_doi: 'This paper has no usable DOI, so a free copy cannot be looked up.',
      no_open_copy: 'No free legal copy of this paper is known.',
      not_found: 'This DOI is not known to the free-PDF index.',
      rate_limited: 'The free-PDF index is busy. Try again in a minute.',
      unavailable: 'The free-PDF index could not be reached. Try again in a moment.',
    };
    return res.json({ found: false, reason: result.reason, message: messages[result.reason] || messages.unavailable });
  } catch (err) {
    console.error('[routes/thesis.js] Free PDF lookup failed:', err);
    return res.status(500).json({ found: false, reason: 'unavailable', message: 'The free-PDF lookup failed.' });
  }
});

router.post('/:id/full-text', authenticateToken, requireApproved, fullTextLimiter, async (req, res) => {
  try {
    const entitlements = await getEffectiveEntitlements(req.user._id);
    const quotas = entitlements && entitlements.quotas;
    if (!quotas || entitlements.plan === 'free' || quotas.canUsePaperSummarizer === false || quotas.canAccessFullTextSummary !== true) {
      return res.status(403).json({
        code: 'FEATURE_LOCKED',
        feature: 'paper_full_text',
        message: 'Reading limitations from the full paper is included in the 7-day trial and in Premium. It is not part of the free plan.',
      });
    }

    const { id } = req.params;
    const inputPaper = (req.body && typeof req.body.paper === 'object' && req.body.paper) || {};
    let pdfUrl = typeof inputPaper.pdfUrl === 'string' ? inputPaper.pdfUrl.trim() : '';
    let doi = typeof inputPaper.doi === 'string' ? inputPaper.doi.trim().slice(0, 300) : '';

    if (mongoose.Types.ObjectId.isValid(id)) {
      const localDoc = await Thesis.findById(id).lean();
      if (localDoc) {
        if (!canReadPublication(req.user, localDoc)) {
          return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
        }
        pdfUrl = localDoc.pdfUrl && String(localDoc.pdfUrl).trim() ? String(localDoc.pdfUrl).trim() : '';
        doi = localDoc.doi || '';
      }
    }

    let foundVia = 'record';
    if (pdfUrl && !isValidDocumentUrl(pdfUrl)) {
      pdfUrl = '';
    }
    if (!pdfUrl && doi) {
      const openCopy = await findOpenAccessPdf({ doi });
      if (openCopy.found && openCopy.pdfUrl) {
        pdfUrl = openCopy.pdfUrl;
        foundVia = 'unpaywall';
      }
    }

    if (!pdfUrl) {
      return res.json({ available: false, reason: 'no_pdf', retryable: false, message: fullTextMessage('no_pdf') });
    }

    const result = await readPaperFullText({ pdfUrl });
    if (!result.ok) {
      return res.json({
        available: false,
        reason: result.reason,
        retryable: isRetryableFullTextReason(result.reason),
        message: fullTextMessage(result.reason),
      });
    }

    return res.json({
      available: true,
      foundVia,
      pdfUrl: result.finalUrl || pdfUrl,
      pageCount: result.pageCount,
      pagesRead: result.pagesRead,
      truncated: Boolean(result.truncated),
      keySections: result.keySections,
      links: result.links,
      sectionTitles: result.sectionTitles,
    });
  } catch (err) {
    console.error('[routes/thesis.js] Full-text reading failed:', err);
    return res.status(500).json({ available: false, reason: 'unreadable', retryable: true, message: 'The full text could not be read for this paper.' });
  }
});

router.get('/datasets/discover', authenticateToken, requireApproved, async (req, res) => {
  try {
    const { q, query, page = 1, limit = 15 } = req.query;
    const term = q ?? query ?? '';
    if (typeof term !== 'string' || term.length > 300) return res.status(400).json({ message: 'Enter one dataset search query of up to 300 characters.' });
    const searchTerm = term.trim();
    const result = await searchGlobalDatasets({ query: searchTerm, page, limit });
    return res.json(result);
  } catch (err) {
    console.error('Dataset search error:', err);
    return res.status(500).json({ message: 'Failed to search datasets.' });
  }
});

router.post('/cite', authenticateToken, requireApproved, (req, res) => {
  try {
    const record = (req.body && req.body.record) ? req.body.record : req.body;
    if (!record || !record.title) {
      return res.status(400).json({ message: 'Record with at least a title is required for citation.' });
    }

    const apa = generateApaCitation(record);
    const bibtex = generateBibtex(record);
    const ris = generateRis(record);

    return res.json({
      apa: apa.citation,
      bibtex: bibtex.citation,
      ris: ris,
      missingFields: Array.from(new Set([...apa.missingFields, ...bibtex.missingFields])),
    });
  } catch (err) {
    console.error('[routes/thesis.js] Failed to generate citations:', err);
    return res.status(500).json({ message: 'Failed to generate citations.' });
  }
});

router.post('/:id/report', authenticateToken, requireApproved, publicationReportLimiter, async (req, res) => {
  try {
    const { issueType, description, title } = req.body || {};
    const cleanIssueType = typeof issueType === 'string' ? issueType : '';
    const cleanDescription = typeof description === 'string' ? description.trim().slice(0, 2000) : '';
    const cleanTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : 'Scholarly Publication';
    const newReport = new Report({
      recordId: String(req.params.id).slice(0, 200),
      title: cleanTitle,
      issueType: normalizeReportIssueType(cleanIssueType),
      description: cleanDescription || 'No details were given.',
      reportedBy: req.user.email,
      status: 'pending',
    });
    await newReport.save();
    emitToAdmins('admin:report_updated', { reportId: String(newReport._id) });

    emailService.notifyAdminNewReport({
      reportId: newReport._id,
      recordId: newReport.recordId,
      issueType: newReport.issueType,
      description: newReport.description,
      reportedBy: newReport.reportedBy,
      title: newReport.title,
    }).catch((err) => console.error('[EmailService] Report notification error:', err.message));

    const reporterEmail = req.user?.email;
    if (reporterEmail) {
      emailService.notifyUserReportSubmitted({
        userEmail: reporterEmail,
        userName: req.user?.name || reporterEmail.split('@')[0],
        title: newReport.title,
        issueType: newReport.issueType,
        reportId: newReport._id,
      }).catch((err) => console.error('[EmailService] User report acknowledgment error:', err.message));
    }

    try {
      const adminUser = await User.findOne({ role: 'admin' });
      const notifPayload = {
        type: 'report_created',
        title: 'Publication Grievance Reported',
        message: `Issue "${newReport.issueType}" reported for "${newReport.title}" by ${newReport.reportedBy}.`,
      };
      if (adminUser) {
        const adminNotif = new Notification({ user: adminUser._id, ...notifPayload });
        await adminNotif.save();
        emitToUser(String(adminUser._id), 'notification:new', adminNotif);
      }
      emitAdminNotification(notifPayload, adminUser ? [String(adminUser._id)] : []);
    } catch (notifErr) {
      console.error('[Thesis] In-app notification error:', notifErr.message);
    }

    return res.status(201).json({
      message: 'Thank you. Your report has been logged persistently for editorial review.',
      reportId: newReport._id,
      report: newReport,
    });
  } catch (err) {
    console.error('[Thesis] Report submission error:', err);
    return res.status(500).json({ message: 'Failed to submit report.' });
  }
});

router.post('/:id/upvote', authenticateToken, requireApproved, async (req, res) => {
  try {
    const rawId = req.params.id;
    if (!rawId) {
      return res.status(400).json({ message: 'Thesis identifier is required.' });
    }

    let thesis = null;
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      thesis = await Thesis.findById(rawId);
    }
    if (!thesis) {
      thesis = await Thesis.findOne({
        $or: [
          { catalogId: rawId },
          { doi: rawId },
        ],
      });
    }

    if (!thesis) {
      return res.status(200).json({
        code: 'EXTERNAL_PAPER_UPVOTE_UNSUPPORTED',
        message: 'Endorsements are currently supported for locally cataloged theses and institutional papers.',
        upvotes: 0,
        hasUpvoted: false,
      });
    }

    if (!isPublicPublication(thesis)) {
      return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
    }
    const userIdStr = req.user._id.toString();
    const alreadyUpvoted = (thesis.upvotedBy || []).some(
      (uid) => (uid?._id ? uid._id.toString() : uid.toString()) === userIdStr
    );

    let updatedThesis;
    let hasUpvoted = !alreadyUpvoted;
    if (alreadyUpvoted) {
      updatedThesis = await Thesis.findOneAndUpdate(
        { _id: thesis._id, upvotedBy: req.user._id },
        {
          $pull: { upvotedBy: req.user._id },
          $inc: { upvotes: -1 },
        },
        { new: true }
      );
    } else {
      updatedThesis = await Thesis.findOneAndUpdate(
        { _id: thesis._id, upvotedBy: { $ne: req.user._id } },
        {
          $addToSet: { upvotedBy: req.user._id },
          $inc: { upvotes: 1 },
        },
        { new: true }
      );
    }

    if (!updatedThesis) {
      updatedThesis = await Thesis.findById(thesis._id);
      if (!updatedThesis) {
        return res.status(404).json({ message: 'Scholarly publication not found in archive.' });
      }
      hasUpvoted = (updatedThesis.upvotedBy || []).some(
        (uid) => (uid?._id ? uid._id.toString() : uid.toString()) === userIdStr
      );
    }

    const finalUpvotes = Math.max(0, updatedThesis.upvotes || 0);
    if ((updatedThesis.upvotes || 0) < 0) {
      await Thesis.findByIdAndUpdate(thesis._id, { upvotes: 0 });
    }

    emitThesisUpdated(updatedThesis);

    return res.json({
      success: true,
      upvotes: finalUpvotes,
      hasUpvoted,
      thesisId: updatedThesis._id,
    });
  } catch (err) {
    console.error('Error upvoting thesis:', err);
    return res.status(500).json({ message: 'Failed to process endorsement.' });
  }
});

router.post('/', authenticateToken, async (req, res) => {
  try {
    if (req.user.role === 'student' && req.user.status !== 'approved') {
      return res.status(403).json({
        message: 'Access restricted: Publication submission is restricted to verified, approved scholars.',
        code: 'APPROVAL_REQUIRED',
      });
    }

    const {
      title,
      abstract,
      category,
      degreeType,
      university,
      department,
      author,
      advisor,
      publisher,
      publishedYear,
      pdfUrl,
      datasetUrl,
      datasetSize,
      datasetFormat,
      codeUrl,
      bibtex,
      pdfStorageRef,
      pdfSizeBytes,
    } = req.body || {};

    const requiredStrings = [title, abstract, university, department, author];
    if (requiredStrings.some(v => typeof v !== 'string' || !v.trim())) {
      return res.status(400).json({
        message: 'Title, abstract, university, department, and author are required.',
      });
    }

    const optionalStrings = [advisor, publisher, category, degreeType, datasetSize, datasetFormat, bibtex, pdfStorageRef];
    if (optionalStrings.some(v => v != null && typeof v !== 'string')) {
      return res.status(400).json({
        message: 'Submitted metadata fields must be plain text values.',
      });
    }

    const cleanPdfUrl = (pdfUrl && typeof pdfUrl === 'string') ? pdfUrl.trim() : '';
    const cleanDatasetUrl = (datasetUrl && typeof datasetUrl === 'string') ? datasetUrl.trim() : '';
    const cleanCodeUrl = (codeUrl && typeof codeUrl === 'string') ? codeUrl.trim() : '';

    if ([pdfUrl, datasetUrl, codeUrl].some(v => v != null && typeof v !== 'string')) {
      return res.status(400).json({ message: 'Repository and document links must be text URLs.' });
    }

    if (cleanDatasetUrl && !isValidDatasetRepositoryUrl(cleanDatasetUrl)) {
      return res.status(400).json({
        message: 'Invalid dataset repository URL. Must be a valid HTTP/HTTPS URL from a recognized repository (e.g. Zenodo, DataCite, GitHub, OSF, Kaggle).',
      });
    }

    if (cleanCodeUrl && !isValidCodeRepositoryUrl(cleanCodeUrl)) {
      return res.status(400).json({
        message: 'Invalid code repository URL. Must be a valid public code repository (e.g. GitHub, GitLab).',
      });
    }

    if (cleanPdfUrl && !isValidDocumentUrl(cleanPdfUrl)) {
      return res.status(400).json({
        message: 'Invalid document/PDF URL. Must be a valid public HTTP/HTTPS URL.',
      });
    }

    const isUploadedPdf = Boolean(pdfStorageRef) && thesisFileStorage.isOwnStorageUrl(cleanPdfUrl, pdfStorageRef);
    if (isUploadedPdf) {
      if (!thesisFileStorage.isUploadedBy(pdfStorageRef, req.user._id)) {
        return res.status(400).json({ message: 'That uploaded file cannot be used here. Please upload your PDF again.' });
      }
      if (await Thesis.exists({ pdfStorageRef })) {
        return res.status(409).json({
          code: 'ALREADY_SUBMITTED',
          message: 'This PDF is already attached to a thesis you submitted. You do not need to send it again.',
        });
      }
    }

    const newThesis = new Thesis({
      title: title.trim(),
      abstract: abstract.trim(),
      category: category || 'Other Disciplines',
      degreeType: degreeType || 'M.Sc. Thesis',
      publicationType: 'thesis',
      university: university.trim(),
      department: department.trim(),
      author: author.trim(),
      advisor: advisor ? advisor.trim() : null,
      publisher: publisher ? publisher.trim() : `${university.trim()} Academic Depository`,
      publishedYear: publishedYear ? parseInt(publishedYear) : new Date().getFullYear(),
      pdfUrl: cleanPdfUrl,
      isDirectPdf: Boolean(cleanPdfUrl && (isUploadedPdf || cleanPdfUrl.includes('/pdf') || cleanPdfUrl.endsWith('.pdf'))),
      pdfStorageRef: isUploadedPdf ? pdfStorageRef : '',
      pdfSizeBytes: isUploadedPdf && Number.isFinite(Number(pdfSizeBytes)) ? Number(pdfSizeBytes) : null,
      datasetUrl: cleanDatasetUrl,
      datasetSize: datasetSize ? datasetSize.trim() : '',
      datasetFormat: datasetFormat ? datasetFormat.trim() : '',
      isOpenDataset: Boolean(cleanDatasetUrl && req.body?.isOpenDataset === true),
      codeUrl: cleanCodeUrl,
      bibtex: bibtex ? bibtex.trim() : '',
      submittedBy: req.user._id,
      status: req.user.role === 'admin' ? 'approved' : 'pending',
      approvedAt: req.user.role === 'admin' ? new Date() : null,
      updatedAt: new Date(),
    });

    await newThesis.save();

    emitThesisCreated(newThesis);

    return res.status(201).json({
      message: req.user.role === 'admin'
        ? 'Thesis created and approved immediately.'
        : 'Thesis submitted successfully. It is now awaiting editorial verification.',
      thesis: newThesis,
    });
  } catch (err) {
    console.error('Error creating thesis:', err);
    return res.status(500).json({ message: 'Failed to deposit thesis record.' });
  }
});

router.put('/:id/approve', authenticateToken, requirePermission(PERMISSIONS.PUBLICATIONS_MODERATE), async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: 'Invalid publication ID.' });
    }
    const now = new Date();
    const thesis = await Thesis.findByIdAndUpdate(
      req.params.id,
      { status: 'approved', approvedAt: now, approvedBy: req.user._id, updatedAt: now },
      { new: true }
    );
    if (!thesis) return res.status(404).json({ message: 'Thesis not found.' });

    emitThesisModerated(thesis);

    await AuditEvent.create({
      actor: req.user._id,
      action: 'publication.approved',
      targetType: 'Thesis',
      targetId: String(thesis._id),
      metadata: { title: thesis.title },
      ipAddress: req.ip || '',
    });

    if (thesis.submittedBy) {
      const notif = new Notification({
        user: thesis.submittedBy,
        type: 'thesis_approved',
        title: 'Publication Approved',
        message: `Your submitted publication "${thesis.title}" has been approved for the academic depository.`,
      });
      await notif.save();
      emitToUser(String(thesis.submittedBy), 'notification:new', notif);
    }

    return res.json({ message: 'Thesis approved for public discovery.', thesis });
  } catch (err) {
    console.error('[routes/thesis.js] Failed to approve thesis:', err);
    return res.status(500).json({ message: 'Failed to approve thesis.' });
  }
});

router.put('/:id/reject', authenticateToken, requirePermission(PERMISSIONS.PUBLICATIONS_MODERATE), async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: 'Invalid publication ID.' });
    }
    const { rejectionReason } = req.body || {};
    if (typeof rejectionReason !== 'string' || !rejectionReason.trim()) {
      return res.status(400).json({ message: 'A mandatory rejection reason is required.' });
    }

    const existing = await Thesis.findById(req.params.id).select('status isApproved').lean();
    if (!existing) return res.status(404).json({ message: 'Thesis not found.' });
    const wasPublic = isPublicPublication(existing);

    const now = new Date();
    const thesis = await Thesis.findByIdAndUpdate(
      req.params.id,
      {
        status: 'rejected',
        rejectionReason: rejectionReason.trim(),
        rejectedBy: req.user._id,
        rejectedAt: now,
        updatedAt: now,
      },
      { new: true }
    );
    if (!thesis) return res.status(404).json({ message: 'Thesis not found.' });

    emitThesisModerated(thesis, { wasPublic });

    await AuditEvent.create({
      actor: req.user._id,
      action: 'publication.rejected',
      targetType: 'Thesis',
      targetId: String(thesis._id),
      metadata: { title: thesis.title, reason: rejectionReason.trim() },
      ipAddress: req.ip || '',
    });

    if (thesis.submittedBy) {
      const notif = new Notification({
        user: thesis.submittedBy,
        type: 'thesis_rejected',
        title: 'Publication Moderation Notice',
        message: `Your submitted publication "${thesis.title}" was not approved: "${rejectionReason.trim()}".`,
      });
      await notif.save();
      emitToUser(String(thesis.submittedBy), 'notification:new', notif);
    }

    return res.json({ message: 'Thesis rejected.', thesis });
  } catch (err) {
    console.error('[routes/thesis.js] Failed to reject thesis:', err);
    return res.status(500).json({ message: 'Failed to reject thesis.' });
  }
});

router.put('/:id/pin', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rawId = req.params.id;
    const requestedPinned = req.body?.isPinned;
    const paperData = req.body?.paper || req.body || {};

    if (!rawId || rawId === 'undefined' || rawId === 'null') {
      return res.status(400).json({ message: 'Valid thesis identifier is required.' });
    }

    let thesis = null;
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      thesis = await Thesis.findById(rawId);
    }
    if (!thesis) {
      thesis = await Thesis.findOne({
        $or: [
          { catalogId: rawId },
          { doi: rawId },
          { title: rawId },
          ...(paperData.catalogId ? [{ catalogId: paperData.catalogId }] : []),
          ...(paperData.doi ? [{ doi: paperData.doi }] : []),
          ...(paperData.title ? [{ title: paperData.title }] : []),
        ],
      });
    }

    if (!thesis) {
      if (requestedPinned === false) {
        emitThesisPinned(rawId, false);
        return res.json({
          message: 'Thesis unpinned successfully.',
          isPinned: false,
          thesisId: rawId,
        });
      }

      const authorList = Array.isArray(paperData.authors)
        ? paperData.authors
        : (paperData.author ? [{ name: paperData.author }] : [{ name: 'Academic Researcher' }]);
      const authorStr = paperData.author || (authorList.length > 0 ? authorList.map((a) => a.name).join(', ') : 'Academic Researcher');

      thesis = new Thesis({
        title: paperData.title || `Scholarly Publication ${rawId}`,
        abstract: paperData.abstract || 'No abstract provided in source catalog.',
        category: paperData.category || 'Other Disciplines',
        degreeType: paperData.degreeType || 'Research Publication',
        publicationType: paperData.publicationType || 'unknown',
        university: paperData.university || paperData.venue || '',
        department: paperData.department || '',
        author: authorStr,
        authors: authorList,
        publisher: paperData.publisher || paperData.venue || '',
        doi: paperData.doi || '',
        publishedYear: paperData.publishedYear ? parseInt(paperData.publishedYear) : null,
        pdfUrl: paperData.pdfUrl || '',
        isDirectPdf: Boolean(paperData.isDirectPdf || (paperData.pdfUrl && paperData.pdfUrl.endsWith('.pdf'))),
        isOpenAccess: paperData.isOpenAccess !== undefined && paperData.isOpenAccess !== null ? Boolean(paperData.isOpenAccess) : null,
        isPinned: true,
        status: 'approved',
        catalogId: paperData.catalogId || undefined,
        submittedBy: req.user._id,
      });

      await thesis.save();
      emitThesisPinned(thesis._id, true);
      emitThesisCreated(thesis);

      return res.json({
        message: 'Publication curated and pinned to repository.',
        isPinned: true,
        thesisId: thesis._id,
      });
    }

    thesis.isPinned = requestedPinned !== undefined ? Boolean(requestedPinned) : !thesis.isPinned;
    await thesis.save();

    emitThesisPinned(thesis._id, thesis.isPinned);

    return res.json({
      message: `Thesis ${thesis.isPinned ? 'pinned' : 'unpinned'} successfully.`,
      isPinned: thesis.isPinned,
      thesisId: thesis._id,
    });
  } catch (err) {
    console.error('Pin thesis error:', err);
    return res.status(500).json({ message: 'Failed to update pin state.' });
  }
});

router.delete('/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rawId = req.params.id;
    if (!rawId || rawId === 'undefined' || rawId === 'null') {
      return res.status(400).json({ message: 'Valid thesis identifier is required.' });
    }

    let thesis = null;
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      thesis = await Thesis.findByIdAndDelete(rawId);
    }
    if (!thesis) {
      return res.status(404).json({
        message: 'Publication record not found in local depository. External federated records cannot be deleted.',
      });
    }

    emitThesisDeleted(thesis);

    if (thesis.pdfStorageRef) {
      await thesisFileStorage.destroyThesisPdfIfUnused(thesis.pdfStorageRef, Thesis);
    }

    return res.json({ message: 'Thesis record purged from repository.' });
  } catch (err) {
    console.error('Delete thesis error:', err);
    return res.status(500).json({ message: 'Failed to delete thesis record.' });
  }
});

module.exports = router;
