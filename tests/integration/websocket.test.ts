import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnvConfig } from '@tradepulse/shared';
import { createApiApp } from '../../apps/api/src/app.js';
import { verifySessionToken } from '../../apps/api/src/auth.js';

describe('Authenticated WebSocket Socket.IO Tests', () => {
  let server: http.Server;
  let io: SocketIOServer;
  let wsUrl = '';
  let apiUrl = '';

  beforeAll(async () => {
    const env = loadEnvConfig();
    const ctx = createApiApp({
      mode: 'DEMO',
      storageMode: 'memory',
      enableQueues: false,
      emitEvent: (ev, payload) => io?.to('authenticated').emit(ev, payload),
    });
    await ctx.init();
    server = http.createServer(ctx.app);
    io = new SocketIOServer(server);
    io.use(async (socket, next) => {
      const cookieHeader = socket.handshake.headers.cookie ?? '';
      const match = cookieHeader
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith(`${env.SESSION_COOKIE_NAME}=`));
      const token = match ? decodeURIComponent(match.split('=')[1]) : undefined;
      if (!token) return next(new Error('Unauthorized'));
      const user = verifySessionToken(token, env.JWT_SECRET);
      if (!user || !(await ctx.repo.getValidSession(user.jti))) return next(new Error('Revoked'));
      next();
    });
    io.on('connection', (s) => {
      void s.join('authenticated');
      s.emit('market:status', { mode: 'DEMO' });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    wsUrl = `http://127.0.0.1:${port}`;
    apiUrl = `${wsUrl}/api/v1`;
  });

  afterAll(async () => {
    io.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects unauthenticated sockets and streams scanner:update events to authenticated sessions', async () => {
    await new Promise<void>((resolve, reject) => {
      const unauth = ioClient(wsUrl, { transports: ['websocket'], reconnection: false });
      unauth.on('connect_error', () => {
        unauth.disconnect();
        resolve();
      });
      unauth.on('connect', () => {
        unauth.disconnect();
        reject(new Error('Unauthenticated socket should have been rejected'));
      });
    });

    const loginRes = await fetch(`${apiUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    const cookies = loginRes.headers.getSetCookie();
    const sCookie = cookies.find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];
    const cCookie = cookies.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    const csrf = cCookie.split('=')[1];

    const received = await new Promise<string[]>((resolve, reject) => {
      const events: string[] = [];
      const sock = ioClient(wsUrl, {
        transports: ['websocket'],
        extraHeaders: { Cookie: sCookie },
      });
      sock.on('market:status', () => {
        events.push('market:status');
        void fetch(`${apiUrl}/scanner/run`, {
          method: 'POST',
          headers: {
            Cookie: `${sCookie}; ${cCookie}`,
            'X-CSRF-Token': csrf,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ timeframe: 'M5' }),
        });
      });
      sock.on('scanner:update', () => {
        events.push('scanner:update');
        sock.disconnect();
        resolve(events);
      });
      sock.on('connect_error', (err) => reject(err));
    });

    expect(received).toContain('market:status');
    expect(received).toContain('scanner:update');
  });
});
