const jwt = require('jsonwebtoken');
const User = require('../models/User');

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('Server configuration error: JWT_SECRET environment variable is required.');
  }
  return secret;
};

const authenticateSession = (allowSuspended = false) => async function authenticateToken(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ message: 'Access denied: Authentication token required.' });
    }

    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);
    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return res.status(401).json({ message: 'User not found or session expired.' });
    }

    if (user.status === 'banned' && !allowSuspended) {
      return res.status(403).json({
        message: 'Account Suspended: Your access has been revoked by administration.',
        status: 'banned',
        banReason: user.banReason || 'Administrative suspension',
      });
    }

    req.user = user;
    next();
  } catch (err) {
    if (err.message && err.message.includes('JWT_SECRET')) {
      console.error(err.message);
      return res.status(500).json({ message: 'Authentication service configuration error.' });
    }
    if (err instanceof jwt.JsonWebTokenError || err instanceof jwt.TokenExpiredError || err instanceof jwt.NotBeforeError || err.name === 'CastError') {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }
    return res.status(503).json({ message: 'Account verification is temporarily unavailable. Please try again.' });
  }
};
const authenticateToken = authenticateSession();
// Suspended members may see their own account status, but cannot use protected features.
const identifyAccount = authenticateSession(true);

const optionalSession = (allowSuspended = false) => async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
      req.user = null;
      return next();
    }

    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);
    const user = await User.findById(decoded.id).select('-password');
    if (user && (allowSuspended || user.status !== 'banned')) {
      req.user = user;
    } else {
      req.user = null;
    }
  } catch (e) {
    req.user = null;
  }
  next();
};
const optionalAuth = optionalSession();
const identifyOptionalAccount = optionalSession(true);

const requireApproved = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  if (req.user.status === 'banned') {
    return res.status(403).json({
      message: 'Account Suspended: Your access has been revoked by administration.',
      status: 'banned',
      banReason: req.user.banReason || 'Administrative suspension',
    });
  }

  if (req.user.status === 'approved' || req.user.role === 'admin' || req.user.role === 'editor') {
    return next();
  }

  return res.status(403).json({
    message: 'Access restricted: Your academic credentials are still pending verification by the admin.',
    status: req.user.status,
  });
};

const requireAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  if (req.user.role === 'admin') {
    return next();
  }

  return res.status(403).json({ message: 'Access denied: Administrator privileges required.' });
};

module.exports = {
  authenticateToken,
  identifyAccount,
  optionalAuth,
  identifyOptionalAccount,
  requireApproved,
  requireAdmin,
  getJwtSecret,
};
