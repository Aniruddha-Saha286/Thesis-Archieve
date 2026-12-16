const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./middleware/auth');
const User = require('./models/User');
const { presence } = require('./services/presenceService');
const { isAllowedOrigin } = require('./utils/allowedOrigins');
const { getMaintenanceStatus } = require('./services/systemSettingService');
const { isPublicPublication } = require('./utils/publicationAccess');

let io = null;
let maintenanceRestricted = true;
let maintenanceRevision = 0;

function hasArchiveAccess(user) {
  if (user?.status === 'banned') return false;
  return !maintenanceRestricted || user?.role === 'admin';
}

function assignSocketRooms(socket, user) {
  for (const room of socket.rooms) {
    if (room === 'archive' || /^(user|account-feed|role|perm):/.test(room)) socket.leave(room);
  }
  if (user) socket.join(`user:${user.id}`);
  if (!hasArchiveAccess(user)) {
    presence.remove(socket.id);
    return;
  }
  if (!user) return;
  if (user.status === 'approved' || ['admin', 'editor'].includes(user.role)) socket.join('archive');
  socket.join(`account-feed:${user.id}`);

  if (user.role === 'admin' && user.status === 'approved') {
    socket.join('role:admin');
    socket.join('perm:students.view');
    socket.join('perm:students.verify');
    socket.join('perm:students.suspend');
    socket.join('perm:documents.view');
    socket.join('perm:payments.view');
    socket.join('perm:payments.review');
    socket.join('perm:publications.moderate');
    socket.join('perm:reports.moderate');
  } else if (user.role === 'editor' && user.status === 'approved') {
    socket.join('role:editor');
    const perms = Array.isArray(user.permissions) ? user.permissions : [];
    for (const p of perms) {
      socket.join(`perm:${p}`);
    }
  }
}

function updateSocketMaintenance(status) {
  ++maintenanceRevision;
  const restricted = !status || status.enabled;
  if (maintenanceRestricted !== restricted) {
    maintenanceRestricted = restricted;
    if (io) {
      for (const socket of io.sockets.sockets.values()) assignSocketRooms(socket, socket.user);
    }
  }
  if (status) io?.emit('system:maintenance_changed', { enabled: status.enabled, message: status.message });
}

async function refreshSocketMaintenance() {
  const revision = maintenanceRevision;
  const status = await getMaintenanceStatus().catch(() => null);
  if (revision === maintenanceRevision && maintenanceRestricted !== (!status || status.enabled)) {
    updateSocketMaintenance(status);
  }
}

function initSocket(httpServer) {
  maintenanceRestricted = true;
  ++maintenanceRevision;
  io = new Server(httpServer, {
    allowRequest: (req, callback) => callback(null, isAllowedOrigin(req.headers.origin)),
    cors: {
      origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Socket.IO CORS: Origin not allowed by security policy.'));
      },
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
      credentials: true,
    },
    pingTimeout: 30000,
    pingInterval: 25000,
  });

  io.use(async (socket, next) => {
    try {
      await refreshSocketMaintenance();
      const rawToken =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '');

      if (rawToken) {
        try {
          const secret = getJwtSecret();
          const decoded = jwt.verify(rawToken, secret);
          if (decoded && decoded.id) {
            const dbUser = await User.findById(decoded.id).select('role status permissions name email');
            if (dbUser) {
              socket.user = {
                id: String(dbUser._id),
                role: dbUser.role,
                status: dbUser.status,
                permissions: dbUser.permissions || [],
                name: dbUser.name,
                expiresAt: decoded.exp * 1000,
              };
            } else {
              socket.user = null;
            }
          }
        } catch (tokenErr) {
          socket.user = null;
        }
      } else {
        socket.user = null;
      }
      return next();
    } catch (err) {
      return next();
    }
  });

  io.on('connection', (socket) => {
    assignSocketRooms(socket, socket.user);
    if (socket.user && hasArchiveAccess(socket.user)) presence.touch(socket.id, socket.user, false);

    socket.on('presence:heartbeat', (payload = {}) => {
      if (socket.user?.expiresAt <= Date.now()) { socket.disconnect(true); return; }
      if (socket.user && hasArchiveAccess(socket.user)) presence.touch(socket.id, socket.user, payload?.active === true);
    });

    socket.on('presence:subscribe', () => {
      const u = socket.user;
      if (u?.status === 'approved' && hasArchiveAccess(u) && (u.role === 'admin' || (u.role === 'editor' && u.permissions.includes('students.view')))) {
        socket.emit('admin:presence', presence.snapshot());
      }
    });

    socket.on('auth:authenticate', async (token) => {
      try {
        if (!token) return;
        const secret = getJwtSecret();
        const decoded = jwt.verify(token, secret);
        if (!decoded || !decoded.id) return;

        const dbUser = await User.findById(decoded.id).select('role status permissions name email');
        if (!dbUser) {
          socket.user = null;
          revokeUserSocketPrivileges(decoded.id);
          socket.emit('auth:error', { message: 'Account suspended or invalid.' });
          socket.disconnect(true);
          return;
        }

        socket.user = {
          id: String(dbUser._id),
          role: dbUser.role,
          status: dbUser.status,
          permissions: dbUser.permissions || [],
          name: dbUser.name,
          expiresAt: decoded.exp * 1000,
        };

        assignSocketRooms(socket, socket.user);
        if (hasArchiveAccess(socket.user)) presence.touch(socket.id, socket.user, false);

        socket.emit('auth:authenticated', {
          userId: socket.user.id,
          role: socket.user.role,
          permissions: socket.user.permissions,
        });
      } catch (err) {
        socket.emit('auth:error', { message: 'Invalid socket authentication token.' });
        socket.disconnect(true);
      }
    });

    socket.on('disconnect', () => {
      presence.remove(socket.id);
      broadcastPresence();
    });
  });

  const timer = setInterval(async () => {
    if (!io.sockets.sockets.size) return;
    await refreshSocketMaintenance();
    for (const socket of io.sockets.sockets.values()) {
      if (socket.user?.expiresAt <= Date.now()) socket.disconnect(true);
    }
    broadcastPresence();
  }, 15000);
  timer.unref();
  io.engine.on('close', () => clearInterval(timer));

  return io;
}

function broadcastPresence() {
  if (io) io.to('perm:students.view').emit('admin:presence', presence.snapshot());
}

function getIO() {
  return io;
}

function revokeUserSocketPrivileges(userId) {
  if (!io || !userId) return;
  const sId = String(userId);
  const room = io.sockets.adapter.rooms.get(`user:${sId}`);
  if (room) {
    for (const socketId of [...room]) {
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        sock.leave('role:admin');
        sock.leave('role:editor');
        sock.leave('perm:students.view');
        sock.leave('perm:students.verify');
        sock.leave('perm:students.suspend');
        sock.leave('perm:documents.view');
        sock.leave('perm:payments.view');
        sock.leave('perm:payments.review');
        sock.leave('perm:publications.moderate');
        sock.leave('perm:reports.moderate');
        if (sock.user) {
          sock.user.role = 'student';
          sock.user.permissions = [];
        }
        sock.emit('auth:revoked', { message: 'Privileges have been modified or account status changed.' });
        sock.disconnect(true);
      }
    }
  }
}

function syncUserSocketRooms(userId, user) {
  if (!io || !userId) return;
  const sId = String(userId);
  const room = io.sockets.adapter.rooms.get(`user:${sId}`);
  if (room) {
    for (const socketId of [...room]) {
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        if (sock.user) {
          sock.user.role = user.role;
          sock.user.status = user.status;
          sock.user.permissions = Array.isArray(user.permissions) ? user.permissions : [];
        }
        assignSocketRooms(sock, {
          id: sId,
          role: user.role,
          status: user.status,
          permissions: Array.isArray(user.permissions) ? user.permissions : [],
        });
      }
    }
  }
}


function emitStudentStatusChanged(studentId, payload) {
  if (!io) return;
  const sId = String(studentId);
  const sanitized = {
    studentId: sId,
    status: payload.status,
    reason: payload.reason || '',
    verifiedAt: payload.verifiedAt || null,
  };
  io.to(`user:${sId}`).emit('user:status_changed', sanitized);
  io.to('role:admin').to('perm:students.view').emit('admin:student_updated', sanitized);
}

function emitNewStudentRegistered(student) {
  if (!io) return;
  io.to('role:admin').to('perm:students.view').emit('admin:new_student_application', {
    studentId: String(student._id || student.id),
    name: student.name,
    email: student.email,
    degreeProgram: student.degreeProgram,
    timestamp: new Date().toISOString(),
  });
}

function emitStudentProfileUpdated(student) {
  if (!io) return;
  const sId = String(student._id || student.id);
  const sanitized = {
    id: sId,
    name: student.name,
    university: student.university,
    degreeProgram: student.degreeProgram,
    researchDomain: student.researchDomain,
  };
  io.to(`user:${sId}`).emit('user:profile_updated', { student: sanitized });
  io.to('role:admin').to('perm:students.view').emit('admin:student_profile_updated', { studentId: sId });
}

function emitThesisCreated(thesis) {
  if (!io) return;
  const minimalAdminPayload = {
    id: String(thesis._id || thesis.id),
    title: thesis.title,
    publicationType: thesis.publicationType,
    author: thesis.author,
    status: thesis.status || 'pending',
    submittedAt: thesis.createdAt || new Date(),
  };

  io.to('role:admin').to('perm:publications.moderate').emit('admin:thesis_submitted', minimalAdminPayload);

  if (thesis.status === 'approved') {
    io.to('archive').emit('thesis:created', {
      id: String(thesis._id || thesis.id),
      title: thesis.title,
      author: thesis.author,
      publishedYear: thesis.publishedYear,
      publicationType: thesis.publicationType,
      isOpenAccess: thesis.isOpenAccess,
      source: thesis.source || 'Local Repository',
    });
  }
}

function emitThesisUpdated(thesis) {
  if (!io) return;
  if (thesis.status !== 'approved' && !(thesis.status == null && thesis.isApproved === true)) return;
  io.to('archive').emit('thesis:updated', {
    id: String(thesis._id || thesis.id),
    title: thesis.title,
    isPinned: thesis.isPinned,
    upvotes: thesis.upvotes || 0,
  });
}

function emitThesisModerated(thesis, { wasPublic = false } = {}) {
  if (!io) return;
  emitToAdmins('admin:thesis_updated', { thesisId: String(thesis._id) });
  if (isPublicPublication(thesis)) emitThesisUpdated(thesis);
  else if (wasPublic) io.to('archive').emit('thesis:catalog_changed');
}

function emitThesisDeleted(thesis) {
  if (!io) return;
  const payload = { thesisId: String(thesis._id) };
  emitToAdmins('admin:thesis_deleted', payload);
  if (isPublicPublication(thesis)) io.to('archive').emit('thesis:deleted', payload);
}

function emitThesisPinned(thesisId, isPinned) {
  if (!io) return;
  io.to('archive').emit('thesis:pinned', { thesisId: String(thesisId), isPinned: Boolean(isPinned) });
}

function emitToUser(userId, event, payload) {
  if (!io || !userId) return;
  const accountEvent = event === 'auth:permissions_updated' || (event === 'notification:new' && payload?.type === 'feedback_reply');
  io.to(`${accountEvent ? 'user' : 'account-feed'}:${String(userId)}`).emit(event, payload);
}

function emitToAdmins(event, payload) {
  if (!io) return;
  let audience = io.to('role:admin');
  if (event.includes('payment')) {
    audience = audience.to('perm:payments.view');
  } else if (event.includes('student')) {
    audience = audience.to('perm:students.view');
  } else if (event.includes('thesis')) {
    audience = audience.to('perm:publications.moderate');
  } else if (event.includes('report')) {
    audience = audience.to('perm:reports.moderate');
  }
  audience.emit(event, payload);
}

function emitAdminNotification(payload, deliveredIds = []) {
  if (!io) return;
  const permission = {
    feedback_new: 'reports.moderate',
    payment_claim: 'payments.view',
    report_created: 'reports.moderate',
    verification_request: 'students.view',
  }[payload.type];
  let audience = io.to('role:admin');
  if (permission) audience = audience.to(`perm:${permission}`);
  if (deliveredIds.length) audience = audience.except(deliveredIds.map(id => `account-feed:${id}`));
  audience.emit('notification:new', payload);
}

module.exports = {
  initSocket,
  getIO,
  updateSocketMaintenance,
  revokeUserSocketPrivileges,
  syncUserSocketRooms,
  emitStudentStatusChanged,
  emitNewStudentRegistered,
  emitStudentProfileUpdated,
  emitThesisCreated,
  emitThesisUpdated,
  emitThesisModerated,
  emitThesisDeleted,
  emitThesisPinned,
  emitToUser,
  emitToAdmins,
  emitAdminNotification,
};
