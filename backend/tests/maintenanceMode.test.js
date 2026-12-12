const assert = require('assert');
const {
  getMaintenanceStatus,
  getCachedMaintenanceStatus,
  setMaintenanceStatus,
} = require('../services/systemSettingService');
const { checkMaintenance } = require('../middleware/maintenanceMiddleware');
const { requireAdmin } = require('../middleware/rbac');

async function runMaintenanceModeTests() {
  console.log('Testing: Admin-Controlled Maintenance Mode & Invariants Suite...');

  function createMockResponse() {
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    return res;
  }

  {
    const status = getCachedMaintenanceStatus();
    assert.strictEqual(typeof status.enabled, 'boolean');
    assert.strictEqual(typeof status.message, 'string');
    console.log('  ✓ [PASS] Cached maintenance status returns authoritative default shape');
  }

  {
    await setMaintenanceStatus({
      enabled: false,
      message: 'System operating normally',
      updatedBy: 'tester',
    });

    let nextCalled = false;
    const req = { baseUrl: '/api', path: '/theses', user: { role: 'student' } };
    const res = createMockResponse();

    await checkMaintenance(req, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true, 'Next must be called when maintenance is disabled');
    assert.strictEqual(res.statusCode, 200);
    console.log('  ✓ [PASS] When maintenance is disabled, student requests proceed without disruption');
  }

  {
    const customNotice = 'Scheduled depository maintenance in progress. Expected return 18:00 UTC.';
    await setMaintenanceStatus({
      enabled: true,
      message: customNotice,
      updatedBy: 'chief_admin',
    });

    const status = getCachedMaintenanceStatus();
    assert.strictEqual(status.enabled, true);
    assert.strictEqual(status.message, customNotice);

    let nextCalled = false;
    const req = { baseUrl: '/api', path: '/theses', user: { role: 'student' } };
    const res = createMockResponse();

    await checkMaintenance(req, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, false, 'Next must NOT be called for blocked student request');
    assert.strictEqual(res.statusCode, 503, 'Must respond with HTTP 503 Service Unavailable');
    assert.strictEqual(res.body?.code, 'MAINTENANCE_MODE');
    assert.strictEqual(res.body?.message, customNotice);
    console.log('  ✓ [PASS] When maintenance is enabled, student requests are blocked with HTTP 503 and custom notice');
  }

  {
    const exemptEndpoints = [
      '/api/health',
      '/api/system/status',
      '/api/auth/google',
      '/api/auth/google/config',
      '/api/auth/me',
      '/api/auth/login',
    ];

    for (const ep of exemptEndpoints) {
      let nextCalled = false;
      const req = { baseUrl: '', path: ep, method: ep.endsWith('/google') || ep.endsWith('/login') ? 'POST' : 'GET', user: null };
      const res = createMockResponse();

      await checkMaintenance(req, res, () => {
        nextCalled = true;
      });

      assert.strictEqual(nextCalled, true, `Endpoint ${ep} must be exempt from maintenance mode`);
      assert.strictEqual(res.statusCode, 200);
    }
    console.log('  ✓ [PASS] Essential health, system status, and authentication routes remain reachable during maintenance');
  }

  {
    let nextCalled = false;
    const req = {
      baseUrl: '/api',
      path: '/theses',
      user: { role: 'admin', email: 'sahaaniruddha2004@gmail.com' },
    };
    const res = createMockResponse();

    await checkMaintenance(req, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true, 'Administrator must bypass maintenance restrictions on any route');
    assert.strictEqual(res.statusCode, 200);
    console.log('  ✓ [PASS] Administrator role bypass allows full access during maintenance');
  }

  {
    let nextCalled = false;
    const req = {
      baseUrl: '/api',
      path: '/admin/system/maintenance',
      user: { role: 'editor' },
    };
    const res = createMockResponse();

    await checkMaintenance(req, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, false, 'Editor and staff paths cannot bypass the maintenance setting');
    assert.strictEqual(res.statusCode, 503);
    console.log('  ✓ [PASS] Editor requests are blocked even on admin URLs');
  }

  {
    let quotaDeducted = false;
    const mockCheckQuota = (req, res, next) => {
      quotaDeducted = true;
      next();
    };

    const req = { baseUrl: '/api', path: '/theses', user: { role: 'student' } };
    const res = createMockResponse();

    await checkMaintenance(req, res, () => {
      mockCheckQuota(req, res, () => {});
    });

    assert.strictEqual(quotaDeducted, false, 'Quota deduction must NEVER occur when maintenance is active');
    console.log('  ✓ [PASS] Zero quota consumption invariant verified (requests rejected before quota middleware)');
  }

  {
    {
      const req = { user: { role: 'student' } };
      const res = createMockResponse();
      let nextCalled = false;
      requireAdmin(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(res.body?.code, 'ADMIN_REQUIRED');
    }

    {
      const req = { user: { role: 'editor', editorPermissions: ['theses.edit'] } };
      const res = createMockResponse();
      let nextCalled = false;
      requireAdmin(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(res.body?.code, 'ADMIN_REQUIRED');
    }

    {
      const req = { user: { role: 'admin' } };
      const res = createMockResponse();
      let nextCalled = false;
      requireAdmin(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, true);
    }
    console.log('  ✓ [PASS] RBAC strictly restricts maintenance toggle to Admin (Editor and Student rejected with 403)');
  }

  await setMaintenanceStatus({
    enabled: false,
    message: 'System operating normally',
    updatedBy: 'tester_cleanup',
  });

  // Simulate a new API process serving requests before anyone has opened the status page.
  const mongoose = require('mongoose');
  const SystemSetting = require('../models/SystemSetting');
  const ready = mongoose.connection.readyState;
  const offline = process.env.OFFLINE_MODE;
  const findOne = SystemSetting.findOne;
  let stored = { enabled: true, message: 'Persisted maintenance break' };
  try {
    delete process.env.OFFLINE_MODE;
    mongoose.connection.readyState = 1;
    SystemSetting.findOne = () => ({
      maxTimeMS() { return this; },
      lean: async () => {
        if (!stored) throw new Error('Database unavailable');
        return { maintenance: stored };
      },
    });
    const member = { role: 'student', status: 'approved' };
    const request = async (method, path, user = member) => {
      const result = createMockResponse();
      await checkMaintenance({ method, path, user }, result, () => { result.passed = true; });
      return result;
    };
    const blocked = await request('GET', '/api/thesis');
    assert.equal(blocked.statusCode, 503);
    assert.equal(blocked.body.message, stored.message);
    assert.equal((await request('POST', '/api/auth/complete-profile')).statusCode, 503);
    assert.equal((await request('GET', '/api/admin/students', { role: 'editor' })).statusCode, 503);
    assert.equal((await request('GET', '/api/research/shared/token')).statusCode, 503);
    const banned = { role: 'student', status: 'banned' };
    assert.equal((await request('GET', '/api/thesis', banned)).statusCode, 403);
    assert((await request('POST', '/api/feedback', banned)).passed);
    assert((await request('GET', '/api/feedback/mine', banned)).passed);
    assert.equal((await request('GET', '/api/feedback/admin', banned)).statusCode, 403);
    stored = { enabled: false };
    assert((await request('GET', '/api/thesis')).passed);
    stored = null;
    assert.equal((await request('GET', '/api/thesis')).body.code, 'STATUS_UNAVAILABLE');
  } finally {
    SystemSetting.findOne = findOne;
    mongoose.connection.readyState = ready;
    if (offline === undefined) delete process.env.OFFLINE_MODE; else process.env.OFFLINE_MODE = offline;
  }

  console.log('\n===============================================================');
  console.log('  MAINTENANCE MODE TESTS PASSED');
  console.log('===============================================================');
}

module.exports = { runMaintenanceModeTests };

if (require.main === module) {
  runMaintenanceModeTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
