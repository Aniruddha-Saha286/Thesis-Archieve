const dns = require('dns');

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();
function configureDns() {
  if (process.env.DNS_SERVERS) {
    const servers = process.env.DNS_SERVERS.split(',').map((s) => s.trim()).filter(Boolean);
    if (servers.length) {
      try {
        dns.setServers(servers);
        return;
      } catch (err) {
        console.warn('[server.js] Could not set custom DNS servers:', err.message);
      }
    }
  }

  try {
    const current = dns.getServers();
    const isLoopbackOnly = !current || current.length === 0 || (current.length === 1 && current[0] === '127.0.0.1');
    if (isLoopbackOnly) {
      let discovered = [];
      if (process.platform === 'win32') {
        try {
          const { execSync } = require('child_process');
          const out = execSync('netsh interface ipv4 show dnsservers', {
            encoding: 'utf8',
            timeout: 2000,
            stdio: ['pipe', 'pipe', 'ignore'],
          });
          discovered = [...new Set(out.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [])].filter((ip) => ip !== '127.0.0.1');
        } catch (_) {}
      }
      const candidates = [...new Set([...discovered, '8.8.8.8', '1.1.1.1', '8.8.4.4'])];
      if (candidates.length) {
        dns.setServers(candidates);
      }
    }
  } catch (_) {}
}

configureDns();

const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const thesisRoutes = require('./routes/thesis');
const uploadRoutes = require('./routes/upload');
const userRoutes = require('./routes/user');
const membershipRoutes = require('./routes/membership');
const institutionsRoutes = require('./routes/institutions');
const authorsRoutes = require('./routes/authors');
const subjectsRoutes = require('./routes/subjects');
const analyticsRoutes = require('./routes/analytics');
const { apiLimiter } = require('./middleware/rateLimit');
const { resolveTrustProxy } = require('./utils/trustProxy');
const { jsonCompression } = require('./utils/jsonCompression');
const feedbackRoutes = require('./routes/feedback');

const app = express();
const PORT = process.env.PORT || 5000;

const trustProxy = resolveTrustProxy(process.env);
app.set('trust proxy', trustProxy);
app.disable('x-powered-by');

if (!process.env.MONGODB_URI) {
  console.error('✗ Fatal Configuration Error: MONGODB_URI environment variable is required.');
  process.exit(1);
}
if (!process.env.JWT_SECRET) {
  console.error('✗ Fatal Configuration Error: JWT_SECRET environment variable is required.');
  process.exit(1);
}

const { isAllowedOrigin } = require('./utils/allowedOrigins');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0');
  if (req.headers.authorization || req.path.startsWith('/api/auth/')) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (process.env.NODE_ENV === 'production' && req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  );
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(new Error('CORS: Origin not allowed by security policy.'));
    },
    credentials: true,
  })
);
app.use('/api', (req, res, next) => req.path === '/health' ? next() : apiLimiter(req, res, next));
app.use(express.json({ limit: '5mb' }));
app.use(jsonCompression());
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(require('./middleware/rejectMongoOperators'));

app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    service: 'The Thesis Archive Scholarly Discovery API',
    mongoStatus: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    federatedProviders: ['OpenAlex', 'arXiv', 'Crossref', 'Europe PMC', 'HAL Open Science', 'DOAJ', 'Semantic Scholar', 'OpenAIRE', 'CORE', 'DBLP'],
  });
});

const systemRoutes = require('./routes/system');
const { identifyOptionalAccount, authenticateToken, requireApproved } = require('./middleware/auth');
const { checkMaintenance } = require('./middleware/maintenanceMiddleware');

app.use('/api/system', systemRoutes);

app.use('/api', identifyOptionalAccount, checkMaintenance);
app.use('/api/auth', authRoutes);

app.use('/api/admin', adminRoutes);
app.use('/api/thesis', thesisRoutes);
app.use('/api/upload', uploadRoutes);
if (userRoutes) {
  app.use('/api/user', userRoutes);
}
app.use('/api/membership', membershipRoutes);
app.use('/api/institutions', institutionsRoutes);
app.use('/api/authors', authorsRoutes);
app.use('/api/subjects', subjectsRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/research', require('./routes/research'));
app.use('/api/feedback', feedbackRoutes);

const { searchGlobalDatasets } = require('./services/datasetDiscoveryService');
app.get('/api/datasets', authenticateToken, requireApproved, async (req, res) => {
  try {
    const { q, query, page = 1, limit = 15 } = req.query;
    const value = q ?? query ?? '';
    if (typeof value !== 'string' || value.length > 300) {
      return res.status(400).json({ message: 'Enter one dataset search query of up to 300 characters.' });
    }
    const searchTerm = value.trim();
    const result = await searchGlobalDatasets({ query: searchTerm, page, limit });
    return res.json(result);
  } catch (err) {
    console.error('[server.js] Dataset discovery error:', err);
    return res.status(500).json({ message: 'Dataset discovery error.' });
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ message: 'This address does not exist on the server.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'The request is too large.' });
  }
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({ message: 'The request could not be read.' });
  }
  if (err && /^CORS:/.test(String(err.message))) {
    return res.status(403).json({ message: 'This site address is not allowed to use the server.' });
  }
  const status = Number(err && (err.status || err.statusCode));
  if (status >= 400 && status < 500) {
    return res.status(status).json({ message: status === 404 ? 'This address does not exist on the server.' : 'The request could not be understood.' });
  }
  console.error(`[server.js] Unhandled error on ${req.method} ${req.originalUrl}:`, err);
  return res.status(500).json({ message: 'Something went wrong on the server.' });
});

const http = require('http');
const { initSocket } = require('./socket');

const server = http.createServer(app);
initSocket(server);

async function startServer() {
  console.log('Connecting to database...');
  try {
    configureDns();
    try {
      await mongoose.connect(process.env.MONGODB_URI);
    } catch (err) {
      const isDnsError = err && err.message && (err.message.includes('querySrv') || err.message.includes('ENOTFOUND') || err.message.includes('ECONNREFUSED'));
      if (isDnsError) {
        let connected = false;
        const fallbackServers = ['202.83.124.254', '10.102.212.249', '8.8.8.8', '1.1.1.1', '8.8.4.4'];
        try {
          console.warn('[server.js] Retrying database connection with fallback DNS servers...');
          dns.setServers(fallbackServers);
          await mongoose.connect(process.env.MONGODB_URI);
          connected = true;
        } catch (_) {}

        if (!connected && process.env.MONGODB_FALLBACK_URI) {
          console.warn('[server.js] Retrying database connection using MONGODB_FALLBACK_URI...');
          await mongoose.connect(process.env.MONGODB_FALLBACK_URI);
          connected = true;
        }

        if (!connected) {
          throw err;
        }
      } else {
        throw err;
      }
    }

    console.log('✓ Successfully connected to MongoDB database!');
    server.listen(PORT, () => {
      console.log(`✓ Thesis Archive API running on http://localhost:${PORT}`);
      console.log(`✓ Realtime WebSocket engine active on port ${PORT}`);
      console.log(`✓ Proxy trust: ${trustProxy === false ? 'off (direct connections)' : trustProxy}`);

      const { runAllScheduledAlerts } = require('./services/topicAlertService');
      require('./services/discoveryFeed').startDiscoveryScheduler();
      runAllScheduledAlerts().catch((err) => console.error('Initial alerts runner error:', err.message));
      const ALERT_INTERVAL_MS = 15 * 60 * 1000;
      setInterval(() => {
        runAllScheduledAlerts().catch((err) => console.error('Alerts runner error:', err.message));
      }, ALERT_INTERVAL_MS);
    });
  } catch (err) {
    console.error('✗ MongoDB connection failed:', err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { app, server, isAllowedOrigin, startServer };
