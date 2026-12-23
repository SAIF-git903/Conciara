import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import { Server as SocketServer } from 'socket.io';
import swaggerUi from 'swagger-ui-express';
import { swaggerSpec } from './config/swagger.js';
import './db/connection.js';
import apiKeyRoutes from './domains/auth/routes/api-keys.routes.js';
import authRoutes from './domains/auth/routes/auth.routes.js';
import integrationsRouter from './domains/integrations/index.js';
import userRoutes from './domains/users/routes/users.routes.js';
import workspaceRoutes from './domains/workspace/routes/index.js';
import publicRoutes from './routes/public.routes.js';
import { setupSocketHandlers } from './socket/connectionHandler.js';
import { setSocketIo } from './socket/index.js';
import { authRateLimiter, generalApiRateLimiter } from './common/middleware/rateLimit.js';
import { cleanupReadNotifications } from './domains/notifications/notification.service.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;
const NOTIFICATION_RETENTION_DAYS = parseInt(process.env.NOTIFICATION_RETENTION_DAYS || '30', 10);
const NOTIFICATION_CLEANUP_INTERVAL_HOURS = parseInt(process.env.NOTIFICATION_CLEANUP_INTERVAL_HOURS || '24', 10);

// Correct client IPs behind reverse proxies (needed for rate limiting, logs, etc.).
// Trust a fixed number of hops: `true` would trust a client-supplied X-Forwarded-For and let
// anyone spoof their IP past the rate limiters. Render's load balancer is one hop.
function resolveTrustProxy(): number | false {
  const raw = process.env.TRUST_PROXY;
  if (raw === undefined || raw === '') return process.env.NODE_ENV === 'production' ? 1 : false;
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  const hops = parseInt(raw, 10);
  return Number.isNaN(hops) || hops < 0 ? 1 : hops;
}
app.set('trust proxy', resolveTrustProxy());

// CORS configuration - allow all localhost ports for development
app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps, Postman, or iframe from same origin)
    if (!origin) return callback(null, true);
    
    // Allow all localhost ports for development
    if (origin.match(/^http:\/\/localhost:\d+$/) || 
        origin.match(/^http:\/\/127\.0\.0\.1:\d+$/)) {
      return callback(null, true);
    }
    
    // In production, you'd want to whitelist specific origins
    callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));

// Paddle hosted checkout success redirect: Paddle sends user to backend URL with ?price_id=&workspace_id=&transaction_id=...
// Redirect to frontend billing page so user sees success state instead of "Cannot GET /"
const FRONTEND_URL = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
app.get('/', (req, res) => {
  const workspaceId = req.query.workspace_id ?? req.query.workspaceId;
  if (workspaceId != null && String(workspaceId).trim() !== '') {
    const id = String(workspaceId).trim();
    return res.redirect(302, `${FRONTEND_URL}/dashboard/${id}/settings/billing?checkout_success=1`);
  }
  res.status(404).json({ error: 'Not found' });
});

// Integrations (webhooks, OAuth callbacks) need raw body for signature verification (must be before express.json())
app.use('/api/integrations', express.raw({ type: 'application/json' }), integrationsRouter);

// In production, never send internal error details (Prisma/SQL/upstream messages) to clients.
// Many handlers attach `details: error.message` to 5xx responses; strip it in one place.
if (process.env.NODE_ENV === 'production') {
  app.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body?: unknown) => {
      if (res.statusCode >= 500 && body && typeof body === 'object' && 'details' in body) {
        const { details: _details, ...rest } = body as Record<string, unknown>;
        return json(rest);
      }
      return json(body);
    };
    next();
  });
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Rate limiting: general API limit for all /api, then stricter per-route limiters
app.use('/api', generalApiRateLimiter);

// Swagger API Documentation (dev only unless ENABLE_API_DOCS=true: it maps every internal route)
if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_API_DOCS === 'true') {
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Conciara API Documentation',
  }));
}

// Routes (JSON body)
app.use('/api/auth', authRateLimiter, authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/api-keys', apiKeyRoutes);
app.use('/api/workspaces', workspaceRoutes);
app.use('/api', publicRoutes);

const server = http.createServer(app);
const io = new SocketServer(server, {
  cors: { origin: true, credentials: true },
  path: '/socket.io',
});
setSocketIo(io);
setupSocketHandlers(io);

async function runNotificationCleanup(): Promise<void> {
  try {
    const deleted = await cleanupReadNotifications(NOTIFICATION_RETENTION_DAYS);
    if (deleted > 0) {
      console.log(
        `[notifications] cleaned ${deleted} read records older than ${NOTIFICATION_RETENTION_DAYS} day(s)`
      );
    }
  } catch (error) {
    console.error('[notifications] cleanup failed:', error);
  }
}

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  runNotificationCleanup();
  const intervalMs = Math.max(1, NOTIFICATION_CLEANUP_INTERVAL_HOURS) * 60 * 60 * 1000;
  setInterval(runNotificationCleanup, intervalMs);
});

