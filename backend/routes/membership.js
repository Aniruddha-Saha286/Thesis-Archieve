const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const User = require('../models/User');
const MembershipOrder = require('../models/MembershipOrder');
const PaymentSubmission = require('../models/PaymentSubmission');
const MembershipPeriod = require('../models/MembershipPeriod');
const TrialGrant = require('../models/TrialGrant');
const AuditEvent = require('../models/AuditEvent');
const Notification = require('../models/Notification');
const { authenticateToken, requireApproved } = require('../middleware/auth');
const { getEffectiveEntitlements, PLAN_LIMITS } = require('../services/entitlementService');
const { getPlan, getPublicPlans } = require('../services/planCatalog');
const { addDhakaDays, addDhakaCalendarMonths, formatDhakaDateTime } = require('../utils/dhakaDate');
const { emitToUser, emitToAdmins, emitAdminNotification } = require('../socket');
const emailService = require('../services/emailService');

router.use(authenticateToken);

function paymentFields(body, requireTransaction = true) {
  const { trxId, senderNumber, receiptUrl, paymentDateTime } = body || {};
  const transaction = typeof trxId === 'string' ? trxId.trim().toUpperCase() : '';
  if ((requireTransaction || trxId !== undefined) && !/^[A-Z0-9]{8,15}$/.test(transaction)) {
    return { message: 'Enter a bKash transaction ID of 8 to 15 letters or digits.' };
  }
  const sender = typeof senderNumber === 'string' ? senderNumber.trim() : '';
  if (senderNumber !== undefined && (typeof senderNumber !== 'string' || (sender && !/^(?:\+?88)?01\d{9}$/.test(sender)))) {
    return { message: 'Enter a valid Bangladesh sender number.' };
  }
  const receipt = typeof receiptUrl === 'string' ? receiptUrl.trim() : '';
  if (receiptUrl !== undefined) {
    if (typeof receiptUrl !== 'string' || receipt.length > 2048) return { message: 'Enter a valid HTTPS receipt link.' };
    if (receipt) {
      let url;
      try { url = new URL(receipt); } catch { return { message: 'Enter a valid HTTPS receipt link.' }; }
      if (url.protocol !== 'https:' || url.username || url.password) return { message: 'Enter a valid HTTPS receipt link.' };
    }
  }
  const paymentDate = paymentDateTime === undefined ? new Date()
    : typeof paymentDateTime === 'string' && paymentDateTime.length <= 40 ? new Date(paymentDateTime) : null;
  if (!paymentDate || Number.isNaN(paymentDate.getTime()) || paymentDate.getTime() > Date.now() + 300000) {
    return { message: 'Enter a valid payment date and time.' };
  }
  return {
    transaction,
    sender: senderNumber === undefined ? undefined : sender.replace(/^\+?88/, ''),
    receipt: receiptUrl === undefined ? undefined : receipt,
    paymentDate,
  };
}

router.get('/plans', (req, res) => {
  return res.json({
    plans: getPublicPlans(),
  });
});

router.get('/status', async (req, res) => {
  try {
    const entitlements = await getEffectiveEntitlements(req.user._id);
    const now = new Date();

    const allActivePeriods = await MembershipPeriod.find({
      user: req.user._id,
      status: 'active',
      expiresAt: { $gt: now },
    }).sort({ startsAt: 1, expiresAt: 1 });

    const currentPeriodDoc = allActivePeriods.find(p => p.startsAt <= now && p.expiresAt > now) || null;
    const futureRenewalDoc = allActivePeriods.find(p => p.startsAt > now && (!currentPeriodDoc || String(p._id) !== String(currentPeriodDoc._id))) || null;

    const formatPeriod = (p) => {
      if (!p) return null;
      const isManual = p.source === 'manual_admin';
      const planDef = getPlan(p.plan || 'premium_6m');
      const effectiveLabel = isManual
        ? (p.customLabel || (p.plan === 'pro_max_12m' ? 'Pro Max Research Grant' : 'Premium Research Grant'))
        : planDef?.label;

      return {
        id: p._id,
        plan: p.plan,
        planCode: p.plan,
        label: effectiveLabel,
        startsAt: p.startsAt,
        expiresAt: p.expiresAt,
        formattedExpiry: formatDhakaDateTime(p.expiresAt),
        source: p.source || 'payment',
        customLabel: p.customLabel || '',
        grantType: p.grantType || 'standard',
        grantReason: p.grantReason || '',
      };
    };

    const currentPeriod = formatPeriod(currentPeriodDoc);
    const futureRenewal = formatPeriod(futureRenewalDoc);

    const activeTrial = await TrialGrant.findOne({
      user: req.user._id,
      status: 'active',
      expiresAt: { $gt: now },
    });

    const pendingPayment = await PaymentSubmission.findOne({
      user: req.user._id,
      status: { $in: ['submitted', 'under_review'] },
    }).sort({ createdAt: -1 });

    const canCancel = Boolean(allActivePeriods.length > 0 || activeTrial);

    return res.json({
      entitlements,
      currentPeriod,
      futureRenewal,
      activePeriod: currentPeriod,
      activeTrial: activeTrial ? {
        id: activeTrial._id,
        policyVersion: activeTrial.policyVersion || 'v1',
        startsAt: activeTrial.startsAt,
        expiresAt: activeTrial.expiresAt,
        formattedExpiry: formatDhakaDateTime(activeTrial.expiresAt),
      } : null,
      canCancel,
      pendingPayment: pendingPayment ? {
        id: pendingPayment._id,
        status: pendingPayment.status,
        trxId: pendingPayment.trxId,
        claimedAmount: pendingPayment.claimedAmountPaisa / 100,
        createdAt: pendingPayment.createdAt,
      } : null,
      serverTime: new Date(),
    });
  } catch (err) {
    console.error('Membership status error:', err);
    return res.status(500).json({ message: 'Failed to retrieve membership status.' });
  }
});

router.post('/cancel', async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const { reason } = req.body || {};
    const cancellationReason = (reason && typeof reason === 'string' && reason.trim())
      ? reason.trim().slice(0, 500)
      : 'Cancelled by user';

    const activePeriods = await MembershipPeriod.find({
      user: user._id,
      status: 'active',
    });

    const activeTrial = await TrialGrant.findOne({
      user: user._id,
      status: 'active',
    });

    if (activePeriods.length === 0 && !activeTrial) {
      return res.status(400).json({
        message: 'No active subscription or trial found to cancel.',
        code: 'NO_ACTIVE_SUBSCRIPTION',
      });
    }

    const now = new Date();

    for (const period of activePeriods) {
      period.status = 'cancelled';
      period.cancelledAt = now;
      period.cancelledBy = user._id;
      period.cancellationReason = cancellationReason;
      await period.save();
    }

    if (activeTrial) {
      activeTrial.status = 'cancelled';
      activeTrial.cancelledAt = now;
      activeTrial.cancellationReason = cancellationReason;
      await activeTrial.save();
    }

    await AuditEvent.create({
      actor: user._id,
      action: 'membership.user_cancelled',
      targetType: 'User',
      targetId: String(user._id),
      metadata: {
        reason: cancellationReason,
        cancelledPeriodsCount: activePeriods.length,
        cancelledTrial: Boolean(activeTrial),
      },
      ipAddress: req.ip || '',
    });

    const notif = new Notification({
      user: user._id,
      type: 'editorial_update',
      title: 'Subscription Cancelled',
      message: 'Your subscription has been cancelled per your request. Your existing research papers, collections, and personal library notes remain completely preserved.',
    });
    await notif.save();

    emitToUser(String(user._id), 'notification:new', notif);
    emitToUser(String(user._id), 'membership:updated', { plan: 'free', expiresAt: null });
    if (emitToAdmins) {
      emitToAdmins('admin:student_updated', { studentId: String(user._id) });
    }

    const entitlements = await getEffectiveEntitlements(user._id);

    return res.json({
      message: 'Your subscription has been successfully cancelled. Your saved papers and collections remain safely intact.',
      entitlements,
      cancelledPeriods: activePeriods.length,
      cancelledTrial: Boolean(activeTrial),
    });
  } catch (err) {
    console.error('Cancel subscription error:', err);
    return res.status(500).json({ message: 'Failed to cancel subscription.' });
  }
});

router.post('/trial', async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    if (user.status !== 'approved') {
      return res.status(403).json({
        message: 'Account verification required before activating the 7-day Premium trial.',
        code: 'VERIFICATION_REQUIRED',
      });
    }

    const [existingTrial, existingPaid] = await Promise.all([
      TrialGrant.findOne({ user: user._id }),
      MembershipPeriod.findOne({ user: user._id }),
    ]);

    if (existingTrial) {
      return res.status(400).json({
        message: 'The 7-day trial has already been utilized on this account.',
        code: 'TRIAL_ALREADY_USED',
      });
    }

    if (existingPaid) {
      return res.status(400).json({
        message: 'Account has previously held a paid membership and is not eligible for trial.',
        code: 'INELIGIBLE_FOR_TRIAL',
      });
    }

    const now = new Date();
    const expiresAt = addDhakaDays(now, 7);

    const trial = new TrialGrant({
      user: user._id,
      startsAt: now,
      expiresAt: expiresAt,
      status: 'active',
      policyVersion: 'v2',
    });
    await trial.save();

    await AuditEvent.create({
      actor: user._id,
      action: 'membership.trial_started',
      targetType: 'TrialGrant',
      targetId: String(trial._id),
      metadata: {
        startsAt: now,
        expiresAt: expiresAt,
        policyVersion: 'v2',
      },
      ipAddress: req.ip || '',
    });

    const notif = new Notification({
      user: user._id,
      type: 'editorial_update',
      title: '7-Day Research Trial Activated',
      message: `Your 7-day Research trial is now active through ${formatDhakaDateTime(expiresAt)}. Enjoy research workspace privileges.`,
    });
    await notif.save();
    emitToUser(String(user._id), 'notification:new', notif);

    const entitlements = await getEffectiveEntitlements(user._id);

    return res.status(201).json({
      message: '7-Day Research Trial activated successfully!',
      trial,
      entitlements,
      formattedExpiry: formatDhakaDateTime(expiresAt),
    });
  } catch (err) {
    console.error('Start trial error:', err);
    return res.status(500).json({ message: 'Failed to start trial.' });
  }
});

router.post('/orders', requireApproved, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const merchantNumber = process.env.BKASH_MERCHANT_NUMBER?.trim().replace(/^\+?88/, '');
    const merchantName = process.env.BKASH_MERCHANT_NAME || 'The Thesis Archive';
    const merchantQr = process.env.BKASH_MERCHANT_QR || '';

    if (!merchantNumber || !/^01[3-9]\d{8}$/.test(merchantNumber)) {
      return res.status(503).json({
        available: false,
        message: 'Online bKash collection is currently undergoing maintenance. Please contact depository staff.',
      });
    }

    const { planCode, plan } = req.body || {};
    if ([planCode, plan].some(value => value !== undefined && typeof value !== 'string')) {
      return res.status(400).json({ message: 'Select a valid paid membership plan.' });
    }
    const targetPlanCode = planCode || plan || 'premium_6m';
    const planDef = getPlan(targetPlanCode);

    if (!planDef.isPaid) {
      return res.status(400).json({
        message: 'Invalid plan selected. Only paid membership tiers (Premium or Pro Max) can generate payment orders.',
      });
    }

    const randSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const orderRef = `ORD-${dateStr}-${randSuffix}`;

    const order = new MembershipOrder({
      orderRef,
      user: user._id,
      plan: planDef.code,
      planCode: planDef.code,
      planName: planDef.name,
      pricePaisa: planDef.pricePaisa,
      currency: planDef.currency || 'BDT',
      durationMonths: planDef.durationMonths,
      status: 'pending',
      merchantNumberSnapshot: merchantNumber,
      merchantNameSnapshot: merchantName,
    });
    await order.save();

    await AuditEvent.create({
      actor: user._id,
      action: 'membership.order_created',
      targetType: 'MembershipOrder',
      targetId: String(order._id),
      metadata: {
        orderRef,
        planCode: planDef.code,
        pricePaisa: planDef.pricePaisa,
        durationMonths: planDef.durationMonths,
      },
      ipAddress: req.ip || '',
    });

    return res.status(201).json({
      order: {
        id: order._id,
        orderRef: order.orderRef,
        plan: planDef.code,
        planCode: planDef.code,
        planName: planDef.name,
        pricePaisa: order.pricePaisa,
        amount: order.pricePaisa / 100,
        currency: order.currency,
        durationMonths: order.durationMonths,
        durationDisplay: planDef.durationDisplay,
        savingsNote: planDef.savingsNote || null,
      },
      paymentInstructions: {
        provider: 'bKash',
        planName: planDef.name,
        merchantName,
        merchantNumber,
        merchantQr,
        orderRef: order.orderRef,
        amount: planDef.price,
        durationDisplay: planDef.durationDisplay,
        steps: [
          `Open your bKash app and select "Make Payment" or "Send Money" to: ${merchantNumber}.`,
          `Enter exact amount: ৳${planDef.price}.`,
          `In the Reference field, enter your unique order reference: ${order.orderRef}.`,
          `Complete payment with your bKash PIN in your mobile app (never share your PIN on any website!).`,
          `Copy your 8-12 character Transaction ID (TrxID) and submit it below for manual verification.`,
        ],
      },
    });
  } catch (err) {
    console.error('Create order error:', err);
    return res.status(500).json({ message: 'Failed to generate membership order.' });
  }
});

router.post('/payments', requireApproved, async (req, res) => {
  try {
    const { orderId } = req.body || {};

    if (typeof orderId !== 'string' || !/^[a-f\d]{24}$/i.test(orderId)) {
      return res.status(400).json({ message: 'Order reference and bKash Transaction ID (TrxID) are required.' });
    }
    const fields = paymentFields(req.body);
    if (fields.message) return res.status(400).json({ message: fields.message });
    const { transaction: normalizedTrxId, sender, receipt, paymentDate } = fields;

    const order = await MembershipOrder.findById(orderId);
    if (!order || String(order.user) !== String(req.user._id)) {
      return res.status(404).json({ message: 'Associated membership order not found.' });
    }

    if (order.status !== 'pending') {
      return res.status(400).json({
        message: `Cannot submit payment for an order with status '${order.status}'. Please create a new order.`,
        code: 'ORDER_NOT_PENDING',
      });
    }

    let existingForOrder = await PaymentSubmission.findOne({ order: order._id });
    if (existingForOrder) {
      if (existingForOrder.status === 'rejected') {
        const duplicateOther = await PaymentSubmission.findOne({
          paymentProvider: 'bkash',
          normalizedTrxId,
          _id: { $ne: existingForOrder._id },
        });
        if (duplicateOther) {
          return res.status(409).json({
            message: 'This bKash Transaction ID has already been submitted for another record.',
            code: 'DUPLICATE_TRANSACTION_ID',
          });
        }

        const updated = await PaymentSubmission.findOneAndUpdate(
          { _id: existingForOrder._id, user: req.user._id, status: 'rejected' },
          { $set: { trxId: normalizedTrxId, normalizedTrxId, senderNumber: sender || '', paymentDateTime: paymentDate,
            receiptUrl: receipt || '', status: 'submitted', rejectionReason: '', reviewedBy: null, reviewedAt: null } },
          { new: true, runValidators: true },
        );
        if (!updated) return res.status(409).json({ message: 'This payment changed. Refresh your payment history.' });
        existingForOrder = updated;
        emitToAdmins('admin:payment_updated', { submissionId: String(updated._id), status: updated.status });

        await AuditEvent.create({
          actor: req.user._id,
          action: 'payment.resubmitted',
          targetType: 'PaymentSubmission',
          targetId: String(existingForOrder._id),
          metadata: {
            orderId: String(order._id),
            normalizedTrxId,
            claimedAmountPaisa: order.pricePaisa,
          },
          ipAddress: req.ip || '',
        });

        emailService.notifyAdminNewPayment({
          senderNumber: existingForOrder.senderNumber,
          trxId: existingForOrder.trxId,
          amount: existingForOrder.claimedAmountPaisa / 100,
          planLabel: order.planName || order.plan,
          userEmail: req.user.email,
          userName: req.user.name,
          orderRef: order.orderRef,
          isResubmission: true,
        }).catch((err) => console.error('[EmailService] Payment resubmission notification error:', err.message));

        emailService.notifyUserPaymentSubmitted({
          userEmail: req.user.email,
          userName: req.user.name,
          orderRef: order.orderRef,
          trxId: existingForOrder.trxId,
          amount: existingForOrder.claimedAmountPaisa / 100,
          planLabel: order.planName || order.plan,
          isResubmission: true,
        }).catch((err) => console.error('[EmailService] User payment receipt error:', err.message));

        try {
          const adminUser = await User.findOne({ role: 'admin' });
          const notifPayload = {
            type: 'payment_claim',
            title: 'bKash Payment Resubmitted',
            message: `${req.user.name || 'Scholar'} (${req.user.email}) resubmitted TrxID: ${existingForOrder.trxId} (৳${existingForOrder.claimedAmountPaisa / 100}) for review.`,
          };
          if (adminUser) {
            const adminNotif = new Notification({ user: adminUser._id, ...notifPayload });
            await adminNotif.save();
            emitToUser(String(adminUser._id), 'notification:new', adminNotif);
          }
          emitAdminNotification(notifPayload, adminUser ? [String(adminUser._id)] : []);
        } catch (notifErr) {
          console.error('[Membership] In-app notification error:', notifErr.message);
        }

        return res.status(200).json({
          message: 'bKash payment claim updated and resubmitted for admin review.',
          submission: {
            id: existingForOrder._id,
            orderRef: order.orderRef,
            trxId: existingForOrder.trxId,
            status: existingForOrder.status,
            amount: existingForOrder.claimedAmountPaisa / 100,
            submittedAt: existingForOrder.updatedAt || existingForOrder.createdAt,
          },
        });
      } else {
        return res.status(409).json({
          message: `This order already has a payment submission currently under status '${existingForOrder.status}'.`,
          code: 'ORDER_ALREADY_HAS_SUBMISSION',
        });
      }
    }

    const existingSubmission = await PaymentSubmission.findOne({
      paymentProvider: 'bkash',
      normalizedTrxId,
    });

    if (existingSubmission) {
      return res.status(409).json({
        message: 'This bKash Transaction ID has already been submitted. Reusing transaction IDs is prohibited. If you believe this is an error, please contact administration.',
        code: 'DUPLICATE_TRANSACTION_ID',
      });
    }

    const submission = new PaymentSubmission({
      order: order._id,
      user: req.user._id,
      paymentProvider: 'bkash',
      trxId: normalizedTrxId,
      normalizedTrxId,
      senderNumber: sender || '',
      paymentDateTime: paymentDate,
      claimedAmountPaisa: order.pricePaisa,
      receiptUrl: receipt || '',
      status: 'submitted',
    });

    await submission.save();
    emitToAdmins('admin:payment_updated', { submissionId: String(submission._id), status: submission.status });

    await AuditEvent.create({
      actor: req.user._id,
      action: 'payment.submitted',
      targetType: 'PaymentSubmission',
      targetId: String(submission._id),
      metadata: {
        orderId: String(order._id),
        normalizedTrxId,
        claimedAmountPaisa: order.pricePaisa,
      },
      ipAddress: req.ip || '',
    });

    emailService.notifyAdminNewPayment({
      senderNumber: submission.senderNumber,
      trxId: submission.trxId,
      amount: submission.claimedAmountPaisa / 100,
      planLabel: order.planName || order.plan,
      userEmail: req.user.email,
      userName: req.user.name,
      orderRef: order.orderRef,
      isResubmission: false,
    }).catch((err) => console.error('[EmailService] Payment submission notification error:', err.message));

    emailService.notifyUserPaymentSubmitted({
      userEmail: req.user.email,
      userName: req.user.name,
      orderRef: order.orderRef,
      trxId: submission.trxId,
      amount: submission.claimedAmountPaisa / 100,
      planLabel: order.planName || order.plan,
      isResubmission: false,
    }).catch((err) => console.error('[EmailService] User payment receipt error:', err.message));

    try {
      const adminUser = await User.findOne({ role: 'admin' });
      const notifPayload = {
        type: 'payment_claim',
        title: 'New bKash Payment Claim',
        message: `${req.user.name || 'Scholar'} (${req.user.email}) submitted TrxID: ${submission.trxId} (৳${submission.claimedAmountPaisa / 100}) for review.`,
      };
      if (adminUser) {
        const adminNotif = new Notification({ user: adminUser._id, ...notifPayload });
        await adminNotif.save();
        emitToUser(String(adminUser._id), 'notification:new', adminNotif);
      }
      emitAdminNotification(notifPayload, adminUser ? [String(adminUser._id)] : []);
    } catch (notifErr) {
      console.error('[Membership] In-app notification error:', notifErr.message);
    }

    return res.status(201).json({
      message: 'bKash payment claim submitted successfully. It is now awaiting manual editorial review in the admin merchant desk.',
      submission: {
        id: submission._id,
        orderRef: order.orderRef,
        trxId: submission.trxId,
        status: submission.status,
        amount: submission.claimedAmountPaisa / 100,
        submittedAt: submission.createdAt,
      },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        message: 'This bKash Transaction ID has already been submitted and cannot be reused.',
        code: 'DUPLICATE_TRANSACTION_ID',
      });
    }
    console.error('Submit payment error:', err);
    return res.status(500).json({ message: 'Failed to record payment submission.' });
  }
});

router.get('/payments/history', async (req, res) => {
  try {
    const history = await PaymentSubmission.find({ user: req.user._id })
      .populate('order', 'orderRef plan planCode planName pricePaisa durationMonths createdAt')
      .sort({ createdAt: -1 });

    const formatted = history.map((sub) => ({
      id: sub._id,
      orderRef: sub.order?.orderRef || 'N/A',
      planName: sub.order?.planName || (sub.order?.durationMonths === 12 ? 'Pro Max Annual' : 'Premium Scholarly Discovery'),
      durationMonths: sub.order?.durationMonths || 6,
      trxId: sub.trxId,
      amount: sub.claimedAmountPaisa / 100,
      currency: 'BDT',
      status: sub.status,
      rejectionReason: sub.rejectionReason,
      adminInstructions: sub.adminInstructions,
      paymentDateTime: sub.paymentDateTime,
      submittedAt: sub.createdAt,
      reviewedAt: sub.reviewedAt,
    }));

    return res.json(formatted);
  } catch (err) {
    console.error('[routes/membership.js] Failed to retrieve payment history:', err);
    return res.status(500).json({ message: 'Failed to retrieve payment history.' });
  }
});

router.post('/payments/:id/correct', requireApproved, async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ message: 'Invalid payment ID.' });
    const fields = paymentFields(req.body, false);
    if (fields.message) return res.status(400).json({ message: fields.message });
    if (!fields.transaction && fields.sender === undefined && fields.receipt === undefined) {
      return res.status(400).json({ message: 'Enter payment details to correct.' });
    }
    const submission = await PaymentSubmission.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!submission) {
      return res.status(404).json({ message: 'Payment submission not found.' });
    }

    if (submission.status === 'approved') {
      return res.status(400).json({ message: 'Approved payments cannot be altered.' });
    }

    const updates = { status: 'submitted', rejectionReason: '', reviewedBy: null, reviewedAt: null };
    if (fields.transaction) {
      const normalizedTrxId = fields.transaction;
      const duplicate = await PaymentSubmission.findOne({
        paymentProvider: 'bkash',
        normalizedTrxId,
        _id: { $ne: submission._id },
      });
      if (duplicate) {
        return res.status(409).json({ message: 'Transaction ID is already in use by another record.' });
      }

      updates.trxId = normalizedTrxId;
      updates.normalizedTrxId = normalizedTrxId;
    }

    if (fields.receipt !== undefined) updates.receiptUrl = fields.receipt;
    if (fields.sender !== undefined) updates.senderNumber = fields.sender;
    const corrected = await PaymentSubmission.findOneAndUpdate(
      { _id: submission._id, user: req.user._id, status: { $ne: 'approved' } },
      { $set: updates }, { new: true, runValidators: true },
    );
    if (!corrected) return res.status(409).json({ message: 'This payment changed. Refresh your payment history.' });
    emitToAdmins('admin:payment_updated', { submissionId: String(corrected._id), status: corrected.status });

    await AuditEvent.create({
      actor: req.user._id,
      action: 'payment.corrected',
      targetType: 'PaymentSubmission',
      targetId: String(submission._id),
      metadata: { correctedTrxId: corrected.normalizedTrxId },
      ipAddress: req.ip || '',
    });

    return res.json({
      message: 'Payment details updated. Re-queued for admin verification.',
      submission: corrected,
    });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Transaction ID is already in use by another record.' });
    console.error('[routes/membership.js] Failed to update payment submission:', err);
    return res.status(500).json({ message: 'Failed to update payment submission.' });
  }
});

module.exports = router;
