const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');
const AuditEvent = require('../models/AuditEvent');
const { getCapabilities } = require('../middleware/rbac');

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getValidatedPrimaryAdminEmail() {
  const envEmail = process.env.PRIMARY_ADMIN_GOOGLE_EMAIL;
  if (!envEmail || typeof envEmail !== 'string') {
    return null;
  }
  const clean = envEmail.trim().toLowerCase();
  if (!clean || clean === '—' || clean.includes('—') || !isValidEmail(clean)) {
    return null;
  }
  return clean;
}

function getGoogleClient() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId || clientId === '—' || clientId.includes('—')) {
    throw new Error('Google OAuth client ID is not configured on the server.');
  }
  return new OAuth2Client(clientId);
}

function toSanitizedUserDto(user) {
  if (!user) return null;
  return {
    id: user._id,
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    banReason: user.status === 'banned' ? user.banReason || 'Administrative suspension' : '',
    permissions: Array.isArray(user.permissions) ? user.permissions : [],
    capabilities: getCapabilities(user),
    isProfileComplete: Boolean(user.isProfileComplete),
    university: user.university || '',
    studentId: user.studentId || '',
    degreeProgram: user.degreeProgram || '',
    researchDomain: user.researchDomain || '',
    thesisGoal: user.thesisGoal || '',
    avatar: user.avatar || null,
    hasVerificationDocument: Boolean(user.idCardProof),
    verifiedAt: user.verifiedAt || null,
  };
}

async function verifyGoogleCredential(credential, options = {}) {
  if (!credential || typeof credential !== 'string') {
    const error = new Error('Google authentication credential (ID token) is required.');
    error.status = 400;
    error.code = 'INVALID_CREDENTIAL';
    throw error;
  }

  const client = options.googleClient || getGoogleClient();
  const clientId = options.clientId || process.env.GOOGLE_CLIENT_ID;

  let ticket;
  try {
    ticket = await client.verifyIdToken({
      idToken: credential,
      audience: clientId,
    });
  } catch (verifyErr) {
    const error = new Error('Invalid, malformed, or expired Google authentication token.');
    error.status = 401;
    error.code = 'TOKEN_VERIFICATION_FAILED';
    error.detail = verifyErr.message;
    throw error;
  }

  const payload = ticket.getPayload();
  if (!payload) {
    const error = new Error('Empty or invalid token payload received from Google.');
    error.status = 401;
    error.code = 'EMPTY_PAYLOAD';
    throw error;
  }

  const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
  if (!validIssuers.includes(payload.iss)) {
    const error = new Error('Invalid token issuer.');
    error.status = 401;
    error.code = 'INVALID_ISSUER';
    throw error;
  }

  if (payload.aud !== clientId) {
    const error = new Error('Token audience does not match application client ID.');
    error.status = 401;
    error.code = 'AUDIENCE_MISMATCH';
    throw error;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < nowSec) {
    const error = new Error('Google authentication token has expired.');
    error.status = 401;
    error.code = 'TOKEN_EXPIRED';
    throw error;
  }

  if (!payload.email || payload.email_verified !== true) {
    const error = new Error('A verified Google email address is required to sign in.');
    error.status = 403;
    error.code = 'EMAIL_NOT_VERIFIED';
    throw error;
  }

  if (!payload.sub || typeof payload.sub !== 'string' || !payload.sub.trim()) {
    const error = new Error('Google authentication token is missing a valid subject identifier.');
    error.status = 401;
    error.code = 'MISSING_SUB';
    throw error;
  }

  return payload;
}

async function resolveAndSyncGoogleUser(payload, reqContext = {}) {
  const email = payload.email.trim().toLowerCase();
  const userName = (payload.name || payload.given_name || 'University Scholar').trim();
  const userAvatar = payload.picture || null;
  const userGoogleId = String(payload.sub).trim();

  const primaryAdminEmail = getValidatedPrimaryAdminEmail();
  const isPrimaryAdmin = Boolean(primaryAdminEmail && email === primaryAdminEmail);

  let user = await User.findOne({ email });

  if (user) {
    if (user.provisionedBy && !user.googleId) {
      // Google can attest current ownership for Gmail and Google Workspace.
      const workspaceAccount = typeof payload.hd === 'string' && payload.hd.trim();
      if (payload.email_verified !== true || (!email.endsWith('@gmail.com') && !workspaceAccount)) {
        throw Object.assign(new Error('Use the Gmail or Google Workspace address registered for this student account.'), {
          status: 403, code: 'GOOGLE_EMAIL_OWNERSHIP_REQUIRED',
        });
      }
      const bound = await User.findOneAndUpdate(
        { _id: user._id, googleId: null },
        { $set: { googleId: userGoogleId, ...(!user.avatar && userAvatar ? { avatar: userAvatar } : {}) } },
        { new: true },
      );
      user = bound || await User.findById(user._id);
      if (!user?.googleId) {
        throw Object.assign(new Error('This account changed. Please sign in again.'), {
          status: 409, code: 'ACCOUNT_CHANGED',
        });
      }
    }
    if (user.googleId && user.googleId !== userGoogleId) {
      if (reqContext.ip) {
        try {
          await AuditEvent.create({
            actor: user._id,
            action: 'AUTH_GOOGLE_SUB_MISMATCH',
            targetType: 'User',
            targetId: String(user._id),
            metadata: {
              email,
              storedSubPrefix: user.googleId.slice(0, 4) + '***',
              attemptedSubPrefix: userGoogleId.slice(0, 4) + '***',
            },
            ipAddress: reqContext.ip,
          });
        } catch (auditErr) {
          console.error('Audit logging failed for sub mismatch:', auditErr);
        }
      }
      const error = new Error('Security Alert: This account is already bound to a different Google identity. Sign-in rejected.');
      error.status = 403;
      error.code = 'ACCOUNT_IDENTITY_MISMATCH';
      throw error;
    }

    if (isPrimaryAdmin) {
      user.role = 'admin';
      user.status = 'approved';
      user.isProfileComplete = true;
      user.googleId = userGoogleId;
      if (userAvatar && !user.avatar) user.avatar = userAvatar;
      if (!user.name || user.name === 'University Scholar') user.name = userName;
      await user.save();
    } else if (user.role === 'editor') {
      if (!user.googleId) user.googleId = userGoogleId;
      if (userAvatar && !user.avatar) user.avatar = userAvatar;
      if (!user.name || user.name === 'University Scholar') user.name = userName;
      await user.save();
    } else if (user.role === 'admin') {
      const error = new Error('Access restricted: This Google account is not configured as the primary administrator.');
      error.status = 403;
      error.code = 'UNAUTHORIZED_ADMIN_IDENTITY';
      throw error;
    } else {
      user.role = 'student';
      if (!user.googleId) user.googleId = userGoogleId;
      if (userAvatar && !user.avatar) user.avatar = userAvatar;
      if (!user.name || user.name === 'University Scholar') user.name = userName;
      await user.save();
    }
  } else {
    if (isPrimaryAdmin) {
      user = new User({
        name: userName,
        email,
        googleId: userGoogleId,
        avatar: userAvatar,
        role: 'admin',
        status: 'approved',
        isProfileComplete: true,
        university: '',
        degreeProgram: 'Depository Administration',
        researchDomain: 'Administration',
      });
      await user.save();
    } else {
      user = new User({
        name: userName,
        email,
        googleId: userGoogleId,
        avatar: userAvatar,
        role: 'student',
        status: 'pending',
        isProfileComplete: false,
        university: '',
        degreeProgram: 'B.Sc. Undergraduate Thesis',
        researchDomain: 'Computer Science & NLP',
      });
      await user.save();
    }
  }

  return user;
}

module.exports = {
  isValidEmail,
  getValidatedPrimaryAdminEmail,
  getGoogleClient,
  toSanitizedUserDto,
  verifyGoogleCredential,
  resolveAndSyncGoogleUser,
};
