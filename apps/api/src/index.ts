import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { createLogger, loadEnvConfig } from '@tradepulse/shared';
import { verifySessionToken } from './auth.js';
import { createApiApp } from './app.js';
import { runMarketScan } from './scanner-service.js';

const env = loadEnvConfig();
const logger = createLogger('api-server');

let io: SocketIOServer | null = null;

const { app, repo, runtime, init, shutdown } = createApiApp({
  emitEvent: (event, payload) => {
    io?.to('authenticated').emit(event, payload);
  },
});

const server = http.createServer(app);
io = new SocketIOServer(server, {
  cors: {
    origin: env.WEB_URL,
    credentials: true,
  },
});

io.use(async (socket, next) => {
  try {
    const cookieHeader = socket.handshake.headers.cookie ?? '';
    const match = cookieHeader
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${env.SESSION_COOKIE_NAME}=`));
    const cookieToken = match ? decodeURIComponent(match.split('=')[1]) : undefined;
    const authToken = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : undefined;
    const token = cookieToken ?? authToken;

    if (!token) {
      next(new Error('Unauthorized WebSocket connection'));
      return;
    }
    const user = verifySessionToken(token, env.JWT_SECRET);
    if (!user) {
      next(new Error('Invalid session token'));
      return;
    }
    const valid = await repo.getValidSession(user.jti);
    if (!valid) {
      next(new Error('Session revoked or expired'));
      return;
    }
    socket.data.user = user;
    next();
  } catch {
    next(new Error('WebSocket authentication error'));
  }
});

io.on('connection', (socket) => {
  void socket.join('authenticated');
  socket.emit('market:status', { mode: runtime.mode, timestamp: Date.now() });
  socket.on('disconnect', () => {
    void socket.leave('authenticated');
  });
});

async function start(): Promise<void> {
  await init();
  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, mode: runtime.mode, storage: repo.kind }, 'TradePulse X API & WebSocket server listening');
    if (runtime.mode === 'DEMO') {
      void (async () => {
        const admin = await repo.findUserByEmail(env.ADMIN_EMAIL);
        if (admin) {
          await runMarketScan(runtime, admin.id);
        }
      })();
    }
  });
}

start().catch((err) => {
  logger.error({ err: err instanceof Error ? err.message : String(err) }, 'Fatal API startup error');
  process.exit(1);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    await shutdown();
    server.close(() => process.exit(0));
  });
}
