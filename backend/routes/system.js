const express = require('express');
const router = express.Router();
const { getMaintenanceStatus } = require('../services/systemSettingService');

router.get('/status', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const status = await getMaintenanceStatus();
    return res.json({
      maintenance: Boolean(status.enabled),
      enabled: Boolean(status.enabled),
      message: status.enabled ? status.message : null,
    });
  } catch {
    return res.status(503).json({ code: 'STATUS_UNAVAILABLE', message: 'Site access could not be verified. Please try again.' });
  }
});

module.exports = router;
