const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { authenticateToken, identifyAccount, getJwtSecret } = require('../middleware/auth');
const { authLimiter, loginLimiter } = require('../middleware/rateLimit');
const realtime = require('../socket');
const registration = require('../services/studentRegistration');
const {
  verifyGoogleCredential,
  resolveAndSyncGoogleUser,
  toSanitizedUserDto,
} = require('../services/googleIdentityService');

const generateToken = (user) => {
  const secret = getJwtSecret();
  return jwt.sign(
    { id: user._id, role: user.role, status: user.status },
    secret,
    { expiresIn: '7d' }
  );
};

router.post('/google', authLimiter, async (req, res) => {
  try {
    const { credential } = req.body;

    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({
        message: 'Google authentication credential (ID token) is required.',
        code: 'MISSING_CREDENTIAL',
      });
    }

    const payload = await verifyGoogleCredential(credential);

    const user = await resolveAndSyncGoogleUser(payload, { ip: req.ip });

    const token = generateToken(user);
    return res.json({
      token,
      user: toSanitizedUserDto(user),
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        message: err.message,
        code: err.code || 'AUTH_ERROR',
        detail: err.detail || undefined,
      });
    }

    console.error('Google Auth Error:', err);
    return res.status(500).json({
      message: 'Failed to process Google authentication.',
      code: 'AUTH_SERVER_ERROR',
    });
  }
});

router.post('/complete-profile', authenticateToken, async (req, res) => {
  try {
    const account = req.user;
    const identityFields = ['name', 'university', 'studentId', 'degreeProgram'];
    const lengths = { name: 120, university: 200, studentId: 100, degreeProgram: 200, researchDomain: 200, thesisGoal: 2000 };
    const updates = {};
    for (const [field, max] of Object.entries(lengths)) {
      if (!Object.hasOwn(req.body || {}, field)) continue;
      const value = req.body[field];
      if (typeof value !== 'string' || value.trim().length > max) {
        return res.status(400).json({ message: 'Check the profile fields and shorten any long entries.' });
      }
      if (value.trim() && value.trim() !== account[field]) updates[field] = value.trim();
    }
    if (account.role === 'student' && account.status === 'approved' && identityFields.some(field => field in updates)) {
      return res.status(409).json({ message: 'Contact the archive team to update verified student details.' });
    }
    if (account.role === 'student' && identityFields.some(field => !(updates[field] || account[field])?.trim())) {
      return res.status(400).json({ message: 'Enter your name, university, student ID, and degree program.' });
    }

    const firstSubmission = account.role === 'student' && account.status === 'pending' && !account.isProfileComplete;
    const filter = { _id: account._id, role: account.role, status: account.status };
    if (firstSubmission) filter.isProfileComplete = { $ne: true };
    const user = await User.findOneAndUpdate(
      filter,
      { $set: { ...updates, isProfileComplete: true } },
      { new: true, runValidators: true }
    ).select('-password');
    if (!user) return res.status(409).json({ message: 'Your account changed. Refresh and try again.' });
    if (firstSubmission) {
      realtime.emitNewStudentRegistered(user);
      registration.notifyAdminOfSubmission(user);
    } else {
      realtime.emitStudentProfileUpdated(user);
    }

    return res.json({
      message: firstSubmission ? 'Student registration submitted for review.' : 'Student profile updated successfully.',
      user: toSanitizedUserDto(user),
    });
  } catch (err) {
    console.error('Complete profile error:', err);
    return res.status(500).json({ message: 'Failed to update profile.' });
  }
});

router.post('/login', loginLimiter, async (req, res) => {
  try {
    if (process.env.ENABLE_LEGACY_ADMIN_LOGIN !== 'true') {
      return res.status(404).json({
        message: 'Legacy password authentication is disabled. Please use the unified Google Sign-In gateway.',
        code: 'LEGACY_AUTH_DISABLED',
      });
    }

    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Administrative email and password are required.' });
    }

    const cleanInput = String(email).trim().toLowerCase();
    const rawPassword = typeof password === 'string' ? password : String(password);

    const user = await User.findOne({
      email: cleanInput,
      role: 'admin',
    });

    if (!user || user.role !== 'admin' || !user.password) {
      await bcrypt.compare(rawPassword, '$2a$12$e8r0.m0X5qR.G5Yy6Z3h.eZ9k2vQp6wRt8s7u4v1y0z1x2w3v4u5t');
      return res.status(401).json({ message: 'Invalid administrative email or password.' });
    }

    const isMatch = await bcrypt.compare(rawPassword, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid administrative email or password.' });
    }

    const token = generateToken(user);
    return res.json({
      token,
      user: toSanitizedUserDto(user),
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'Server error during administrative authentication.' });
  }
});

router.get('/me', identifyAccount, async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    user: toSanitizedUserDto(req.user),
  });
});

module.exports = router;
