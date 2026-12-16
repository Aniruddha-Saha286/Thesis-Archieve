const express = require('express');
const router = express.Router();
const { authenticateToken, requireApproved } = require('../middleware/auth');
const { suggestInstitutions } = require('../services/institutionService');
const { getInstitutionResearchLandscape } = require('../services/institutionAnalyticsService');
const { analyticsLimiter } = require('../middleware/rateLimit');
const { readLookup, readOpenAlexId } = require('../utils/discoveryInput');

router.use(authenticateToken, requireApproved);

router.get('/suggest', async (req, res) => {
  try {
    const { academic_only } = req.query;
    const input = readLookup(req.query);
    if (!input || (academic_only !== undefined && !['true', 'false'].includes(academic_only))) {
      return res.status(400).json({ message: 'Enter one institution search term and a result limit of 1 to 25.' });
    }

    const results = await suggestInstitutions({
      query: input.searchTerm,
      academicOnly: academic_only !== 'false',
      limit: input.limit,
    });

    return res.json(results);
  } catch (err) {
    console.error('Institution suggest route error:', err.message);
    return res.status(500).json({ message: 'Failed to retrieve institution suggestions' });
  }
});

router.get('/:id/analytics', analyticsLimiter, async (req, res) => {
  try {
    const id = readOpenAlexId(req.params.id, 'I');
    const { fromYear, toYear, forceRefresh } = req.query;
    const validYear = value => value === undefined || (typeof value === 'string' && /^\d{4}$/.test(value) && Number(value) >= 1600 && Number(value) <= new Date().getFullYear() + 1);
    if (
      !id ||
      !validYear(fromYear) ||
      !validYear(toYear) ||
      (fromYear && toYear && Number(fromYear) > Number(toYear)) ||
      (forceRefresh !== undefined && !['true', 'false'].includes(forceRefresh))
    ) {
      return res.status(400).json({ message: 'Enter a valid OpenAlex institution and publication-year range.' });
    }

    const result = await getInstitutionResearchLandscape({
      institutionId: id,
      fromYear,
      toYear,
      forceRefresh: forceRefresh === 'true',
    });

    if (result.error) {
      return res.status(result.statusCode || 500).json(result);
    }

    return res.json(result);
  } catch (err) {
    console.error('Institution analytics route error:', err);
    return res.status(500).json({
      message: 'Failed to retrieve institution research landscape analytics.',
      code: 'ANALYTICS_ERROR',
    });
  }
});

module.exports = router;
