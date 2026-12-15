const mongoose = require('mongoose');
const User = require('../models/User');
const TrialGrant = require('../models/TrialGrant');
const MembershipPeriod = require('../models/MembershipPeriod');
const AuditEvent = require('../models/AuditEvent');
const { isValidEmail, getValidatedPrimaryAdminEmail } = require('./googleIdentityService');
const { PLAN_CATALOG } = require('./planCatalog');
const { addDhakaCalendarMonths, addDhakaDays } = require('../utils/dhakaDate');

const FIELD_LENGTHS = { name: 120, email: 254, university: 200, studentId: 100, degreeProgram: 200 };
const INITIAL_PLANS = ['free', 'trial_v2', 'premium_6m', 'pro_max_12m'];

function invalid(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function provisionStudent(body, { actorId, ip }) {
  const details = {};
  for (const [field, max] of Object.entries(FIELD_LENGTHS)) {
    const value = typeof body?.[field] === 'string' ? body[field].trim() : '';
    if (!value || value.length > max) {
      throw invalid('Enter the student’s name, Google email, university, student ID, and degree program within the field limits.');
    }
    details[field] = value;
  }
  details.email = details.email.toLowerCase();
  if (!isValidEmail(details.email) || details.email === getValidatedPrimaryAdminEmail()) {
    throw invalid('Enter a valid Google sign-in email for the student.');
  }

  const planCode = body.planCode ?? 'free';
  if (!INITIAL_PLANS.includes(planCode)) throw invalid('Select one of the available student membership plans.');
  const plan = PLAN_CATALOG[planCode];
  const grantReason = typeof body.grantReason === 'string' ? body.grantReason.trim() : '';
  if (plan.isPaid && (grantReason.length < 5 || grantReason.length > 500)) {
    throw invalid('Enter a membership grant reason between 5 and 500 characters.');
  }

  const startsAt = new Date();
  const expiresAt = plan.isPaid ? addDhakaCalendarMonths(startsAt, plan.durationMonths)
    : plan.durationDays ? addDhakaDays(startsAt, plan.durationDays) : null;

  return mongoose.connection.transaction(async session => {
    const [student] = await User.create([{
      ...details,
      role: 'student',
      status: 'approved',
      isProfileComplete: true,
      verifiedAt: startsAt,
      verifiedBy: actorId,
      provisionedBy: actorId,
    }], { session });

    if (plan.isPaid) {
      await MembershipPeriod.create([{
        user: student._id, plan: planCode, startsAt, expiresAt,
        source: 'manual_admin', grantedBy: actorId, grantReason, customLabel: plan.label,
      }], { session });
    } else if (planCode === 'trial_v2') {
      await TrialGrant.create([{ user: student._id, startsAt, expiresAt, policyVersion: 'v2' }], { session });
    }

    await AuditEvent.create([{
      actor: actorId, action: 'STUDENT_PROVISIONED', targetType: 'User', targetId: String(student._id),
      metadata: { planCode, expiresAt, ...(plan.isPaid ? { grantReason } : {}) },
      ipAddress: ip || '',
    }], { session });

    return { student, membership: { planCode, label: plan.label, expiresAt } };
  });
}

module.exports = { provisionStudent };
