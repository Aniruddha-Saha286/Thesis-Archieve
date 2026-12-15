const User = require('../models/User');
const Notification = require('../models/Notification');
const { emitToUser } = require('../socket');
const emailService = require('./emailService');

function notifyAdminOfSubmission(student) {
  saveAdminNotification(student).catch(err => console.error('[Registration] In-app notification failed:', err.message));
  emailService.notifyAdminNewRegistration({
    studentName: student.name,
    university: student.university,
  }).catch(err => console.error('[Registration] Email notification failed:', err.message));
}

async function saveAdminNotification(student) {
  const admin = await User.findOne({ role: 'admin', status: 'approved' }).select('_id');
  if (!admin) return;

  const notification = await Notification.create({
    user: admin._id,
    type: 'verification_request',
    title: 'New student registration',
    message: `${student.name} submitted an application for review. Open New students in Admin Desk to review it.`,
    data: { studentId: String(student._id) },
  });
  emitToUser(String(admin._id), 'notification:new', notification);
}

module.exports = { notifyAdminOfSubmission };
