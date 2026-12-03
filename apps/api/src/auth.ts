import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { loadEnvConfig, verifyPassword, verifyTimingSafeSecret } from '@tradepulse/shared';
import type { PlatformRepository } from './repositories/types.js';

export interface AuthPayload {
  userId: string;
  email: string;
  role: 'ADMIN' | 'USER';
  jti: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthPayload;
  authSource?: 'cookie' | 'bearer';
}

export function generateSessionJti(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function signSessionToken(payload: AuthPayload, secret: string, ttlHours: number): string {
  return jwt.sign(payload, secret, { expiresIn: `${ttlHours}h` });
}

export function verifySessionToken(token: string, secret: string): AuthPayload | null {
  try {
    const decoded = jwt.verify(token, secret) as AuthPayload;
    if (!decoded || typeof decoded.userId !== 'string' || typeof decoded.jti !== 'string') return null;
    return decoded;
  } catch {
    return null;
  }
}

export function createAuthMiddleware(
  repo: PlatformRepository,
  getSecret: () => string,
  getCookieName: () => string,
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const cookieToken = req.cookies?.[getCookieName()] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const token = cookieToken ?? bearerToken;

    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
      return;
    }

    const payload = verifySessionToken(token, getSecret());
    if (!payload) {
      res.status(401).json({ error: { code: 'INVALID_SESSION', message: 'Session expired or invalid.' } });
      return;
    }

    const activeSession = await repo.getValidSession(payload.jti);
    if (!activeSession) {
      res.status(401).json({ error: { code: 'SESSION_REVOKED', message: 'Session has been revoked or expired.' } });
      return;
    }

    req.user = payload;
    req.authSource = cookieToken ? 'cookie' : 'bearer';
    next();
  };
}

export function createCsrfMiddleware(getCsrfCookieName: () => string, allowedOrigin: string) {
  const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!mutatingMethods.has(req.method.toUpperCase())) {
      next();
      return;
    }
    // Bearer-only API clients are immune to browser cookie CSRF; enforce CSRF on cookie-auth mutations
    if (req.authSource !== 'cookie') {
      next();
      return;
    }

    const origin = req.header('origin');
    if (origin && origin !== allowedOrigin) {
      res.status(403).json({ error: { code: 'CSRF_ORIGIN_MISMATCH', message: 'Invalid request origin.' } });
      return;
    }

    const cookieCsrf = req.cookies?.[getCsrfCookieName()] as string | undefined;
    const headerCsrf = req.header('x-csrf-token');
    if (!cookieCsrf || !headerCsrf || !verifyTimingSafeSecret(headerCsrf, cookieCsrf)) {
      res.status(403).json({ error: { code: 'CSRF_TOKEN_INVALID', message: 'Missing or invalid CSRF token.' } });
      return;
    }
    next();
  };
}

export function requireRole(role: 'ADMIN' | 'USER') {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
      return;
    }
    if (role === 'ADMIN' && req.user.role !== 'ADMIN') {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Administrator role required.' } });
      return;
    }
    next();
  };
}

export function validateCredentials(password: string, storedHash: string): boolean {
  return verifyPassword(password, storedHash);
}

export function getEnvSecurityConfig() {
  const env = loadEnvConfig();
  return {
    jwtSecret: env.JWT_SECRET,
    cookieName: env.SESSION_COOKIE_NAME,
    csrfCookieName: env.CSRF_COOKIE_NAME,
    ttlHours: env.SESSION_TTL_HOURS,
    isProd: env.NODE_ENV === 'production',
  };
}
