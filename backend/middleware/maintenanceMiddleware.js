const { getMaintenanceStatus } = require('../services/systemSettingService');

function isOwnSupportRoute(method, path) {
  return (method === 'POST' && (path === '/api/feedback' || /^\/api\/feedback\/[a-f0-9]{24}\/replies$/.test(path))) ||
    (['GET', 'HEAD'].includes(method) && path === '/api/feedback/mine') ||
    (method === 'PUT' && /^\/api\/feedback\/[a-f0-9]{24}\/seen$/.test(path));
}

async function checkMaintenance(req, res, next) {
  const path = ((req.baseUrl || '') + (req.path || '')).toLowerCase().replace(/\/+$/, '');
  const method = req.method;
  const publicStatus = ['GET', 'HEAD'].includes(method) && ['/api/health', '/api/system/status', '/api/auth/me', '/api/auth/google/config'].includes(path);
  const signIn = method === 'POST' && ['/api/auth/google', '/api/auth/login'].includes(path);
  if (publicStatus || signIn || isOwnSupportRoute(method, path)) return next();

  if (req.user?.status === 'banned') {
    return res.status(403).json({
      code: 'ACCOUNT_SUSPENDED',
      status: 'banned',
      message: 'Your account is suspended.',
      banReason: req.user.banReason || 'Administrative suspension',
    });
  }
  if (req.user?.role === 'admin') return next();

  let status;
  try {
    status = await getMaintenanceStatus();
  } catch {
    return res.status(503).json({ code: 'STATUS_UNAVAILABLE', message: 'Site access could not be verified. Please try again.' });
  }
  if (!status.enabled) return next();

  return res.status(503).json({
    code: 'MAINTENANCE_MODE',
    message: status.message,
  });
}

module.exports = { checkMaintenance };
