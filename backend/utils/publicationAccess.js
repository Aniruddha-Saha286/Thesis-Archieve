const { PERMISSIONS } = require('../constants/permissions');

function isPublicPublication(record) {
  return record?.status === 'approved' || (record?.status == null && record?.isApproved === true);
}

function canReadPublication(user, record) {
  if (!record || user?.status === 'banned') return false;
  if (isPublicPublication(record)) return true;
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'editor' && Array.isArray(user.permissions) &&
      user.permissions.includes(PERMISSIONS.PUBLICATIONS_MODERATE)) return true;
  return Boolean(record.submittedBy && String(record.submittedBy) === String(user._id));
}

module.exports = { isPublicPublication, canReadPublication };
