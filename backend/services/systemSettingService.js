const mongoose = require('mongoose');
const SystemSetting = require('../models/SystemSetting');

let cachedMaintenance = {
  enabled: false,
  message: 'Sorry, maintenance is currently in progress. Please try again later.',
  updatedAt: null,
  updatedBy: null,
};

async function getMaintenanceStatus() {
  if (process.env.OFFLINE_MODE === 'true' && process.env.NODE_ENV !== 'production') {
    return { ...cachedMaintenance };
  }
  if (mongoose.connection.readyState !== 1) throw new Error('System settings are unavailable.');
  const setting = await SystemSetting.findOne({ key: 'site_config' }).maxTimeMS(3000).lean();
  return {
    enabled: setting?.maintenance?.enabled === true,
    message: setting?.maintenance?.message || 'Sorry, maintenance is currently in progress. Please try again later.',
    updatedAt: setting?.maintenance?.updatedAt || null,
    updatedBy: setting?.maintenance?.updatedBy || null,
  };
}

function getCachedMaintenanceStatus() {
  return { ...cachedMaintenance };
}

async function setMaintenanceStatus({ enabled, message, updatedBy }) {
  const cleanMsg =
    (message && String(message).trim()) ||
    'Sorry, maintenance is currently in progress. Please try again later.';

  if (process.env.OFFLINE_MODE === 'true' && process.env.NODE_ENV !== 'production') {
    cachedMaintenance = {
      enabled: Boolean(enabled),
      message: cleanMsg,
      updatedAt: new Date(),
      updatedBy: updatedBy || 'admin',
    };
    return { ...cachedMaintenance };
  }
  if (mongoose.connection.readyState !== 1) throw new Error('System settings are unavailable.');

  const doc = await SystemSetting.findOneAndUpdate(
    { key: 'site_config' },
    {
      $set: {
        'maintenance.enabled': Boolean(enabled),
        'maintenance.message': cleanMsg,
        'maintenance.updatedAt': new Date(),
        'maintenance.updatedBy': updatedBy || 'admin',
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  ).lean();

  cachedMaintenance = {
    enabled: Boolean(doc.maintenance?.enabled),
    message: doc.maintenance?.message || cleanMsg,
    updatedAt: doc.maintenance?.updatedAt || new Date(),
    updatedBy: doc.maintenance?.updatedBy || updatedBy,
  };

  return { ...cachedMaintenance };
}

module.exports = {
  getMaintenanceStatus,
  getCachedMaintenanceStatus,
  setMaintenanceStatus,
};
