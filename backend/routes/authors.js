const express = require('express');
const router = express.Router();
const { authenticateToken, requireApproved } = require('../middleware/auth');
const { searchAuthors, getAuthorProfile, getAuthorWorks } = require('../services/authorService');
const { readLookup, readOpenAlexId, readPositiveInteger } = require('../utils/discoveryInput');

router.use(authenticateToken, requireApproved);

router.get('/search', async (req, res) => {
  try {
    const input = readLookup(req.query);
    if (!input) return res.status(400).json({ message: 'Enter one author search term and a result limit of 1 to 25.' });

    const results = await searchAuthors({
      query: input.searchTerm,
      limit: input.limit,
    });

    return res.json(results);
  } catch (err) {
    console.error('Author search route error:', err.message);
    return res.status(500).json({ message: 'Failed to search authors' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const authorId = readOpenAlexId(req.params.id, 'A');
    if (!authorId) {
      return res.status(400).json({ message: 'Author ID is required' });
    }

    const profile = await getAuthorProfile(authorId);
    if (!profile) {
      return res.status(404).json({ message: 'Author not found' });
    }

    return res.json(profile);
  } catch (err) {
    console.error('Author profile route error:', err.message);
    return res.status(500).json({ message: 'Failed to retrieve author profile' });
  }
});

router.get('/:id/works', async (req, res) => {
  try {
    const authorId = readOpenAlexId(req.params.id, 'A');
    if (!authorId) {
      return res.status(400).json({ message: 'Author ID is required' });
    }
    const page = readPositiveInteger(req.query.page, 1, 1000);
    const limit = readPositiveInteger(req.query.limit, 20, 50);
    const sort = req.query.sort ?? 'citations';
    if (!page || !limit || !['citations', 'newest', 'relevance'].includes(sort)) {
      return res.status(400).json({ message: 'Enter a valid page, result limit, and author works sort order.' });
    }
    const worksResult = await getAuthorWorks(authorId, { page, limit, sort });
    return res.json(worksResult);
  } catch (err) {
    console.error('Author works route error:', err.message);
    return res.status(500).json({ message: 'Failed to retrieve author publications' });
  }
});

module.exports = router;
