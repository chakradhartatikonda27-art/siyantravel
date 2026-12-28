import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { getSessionUser, hasPermission } from './src/auth.js';
import { HttpError, json } from './src/helpers.js';
import { registerAuthRoutes } from './src/routes/auth.js';
import { registerBootstrapRoutes } from './src/routes/bootstrap.js';
import { registerPublicRoutes } from './src/routes/public.js';
import { registerLeadRoutes } from './src/routes/leads.js';
import { registerAppointmentRoutes } from './src/routes/appointments.js';
import { registerCustomerRoutes } from './src/routes/customers.js';
import { registerPackageRoutes } from './src/routes/packages.js';
import { registerQuotationRoutes } from './src/routes/quotations.js';
import { registerBookingRoutes } from './src/routes/bookings.js';
import { registerTripRoutes } from './src/routes/trips.js';
import { registerVendorRoutes } from './src/routes/vendors.js';
import { registerBillingRoutes } from './src/routes/billing.js';
import { registerMarketingRoutes } from './src/routes/marketing.js';
import { registerCommunicationRoutes } from './src/routes/communication.js';
import { registerSettingsRoutes } from './src/routes/settings.js';
import { registerAiRoutes } from './src/routes/ai.js';
import { registerRateCardRoutes } from './src/routes/rates.js';
import { registerExcelRoutes } from './src/routes/excel.js';
import { registerPlannerRoutes } from './src/routes/planner.js';
import { registerEnterpriseRoutes } from './src/routes/enterprise.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
};

function createRouter() {
  const routes = [];
  return {
    add(method, pattern, handler, options = {}) {
      const parts = pattern.split('/').filter(Boolean);
      routes.push({ method, parts, handler, options });
    },
    match(method, pathname) {
      const reqParts = pathname.split('/').filter(Boolean);
      for (const route of routes) {
        if (route.method !== method) continue;
        if (route.parts.length !== reqParts.length) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < route.parts.length; i++) {
          const rp = route.parts[i];
          const up = reqParts[i];
          if (rp.startsWith(':')) {
            params[rp.slice(1)] = decodeURIComponent(up);
          } else if (rp !== up) {
            ok = false;
            break;
          }
        }
        if (ok) return { route, params };
      }
      return null;
    },
  };
}

export function createRequestHandler({ seed = true } = {}) {
  getDb();
  if (seed) seedDatabase();

  const router = createRouter();
  router.add('GET', '/api/health', (_req, res) => {
    json(res, 200, { ok: true, service: 'yatralane-crm', db: 'sqlite' });
  });

  registerAuthRoutes(router);
  registerBootstrapRoutes(router);
  registerPublicRoutes(router);
  registerLeadRoutes(router);
  registerAppointmentRoutes(router);
  registerCustomerRoutes(router);
  registerPackageRoutes(router);
  registerQuotationRoutes(router);
  registerBookingRoutes(router);
  registerTripRoutes(router);
  registerVendorRoutes(router);
  registerBillingRoutes(router);
  registerMarketingRoutes(router);
  registerCommunicationRoutes(router);
  registerSettingsRoutes(router);
  registerAiRoutes(router);
  registerRateCardRoutes(router);
  registerExcelRoutes(router);
  registerPlannerRoutes(router);
  registerEnterpriseRoutes(router);

  return async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (pathname.startsWith('/api/')) {
        const matched = router.match(req.method || 'GET', pathname);
        if (!matched) {
          return json(res, 404, { error: 'Endpoint not found' });
        }
        const { route, params } = matched;
        let user = null;
        if (route.options.auth || route.options.perm) {
          user = getSessionUser(req);
          if (!user) {
            return json(res, 401, { error: 'Authentication required' });
          }
          if (route.options.perm) {
            const perms = Array.isArray(route.options.perm) ? route.options.perm : [route.options.perm];
            if (!hasPermission(user, ...perms)) {
              return json(res, 403, { error: 'Your role does not have permission for this action' });
            }
          }
        }
        await route.handler(req, res, { params, query: url.searchParams, user });
        return;
      }

      // Static files
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, relPath);
      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let filePath = fullPath;
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(PUBLIC_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      const hdrs = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
      if (relPath === 'sw.js' || relPath === 'manifest.webmanifest') {
        hdrs['Cache-Control'] = 'no-cache';
      }
      res.writeHead(200, hdrs);
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      if (err instanceof HttpError) {
        return json(res, err.status, { error: err.message });
      }
      console.error('Server error:', err);
      json(res, 500, { error: 'Internal server error' });
    }
  };
}

export function createAppServer({ seed = true } = {}) {
  return http.createServer(createRequestHandler({ seed }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = createAppServer({ seed: true });
  server.listen(port, () => {
    console.log(`Yatralane Travel CRM running at http://localhost:${port}`);
  });
}
