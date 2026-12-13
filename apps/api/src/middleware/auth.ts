import type { PrismaClient } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { jwtVerify } from "jose";
import { UnauthorizedError } from "../common/errors/app-error.js";

export interface AuthPrincipal {
  userId: string;
  sessionId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthPrincipal;
    }
  }
}

export function createRequireAuth(prisma: PrismaClient, jwtSecret: string) {
  const secretKey = new TextEncoder().encode(jwtSecret);

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      next(new UnauthorizedError("MISSING_TOKEN", "Authorization Bearer token is required."));
      return;
    }

    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) {
      next(new UnauthorizedError("MISSING_TOKEN", "Authorization Bearer token is empty."));
      return;
    }

    let userId: string | undefined;
    let sessionId: string | undefined;
    try {
      const verified = await jwtVerify(token, secretKey, {
        algorithms: ["HS256"],
      });
      if (typeof verified.payload.sub === "string") {
        userId = verified.payload.sub;
      }
      if (typeof verified.payload.sid === "string") {
        sessionId = verified.payload.sid;
      }
    } catch {
      next(new UnauthorizedError("INVALID_TOKEN", "Access token is invalid or expired."));
      return;
    }

    if (!userId || !sessionId) {
      next(new UnauthorizedError("INVALID_TOKEN", "Access token claims are incomplete."));
      return;
    }

    const session = await prisma.session.findFirst({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });

    if (!session) {
      next(new UnauthorizedError("SESSION_REVOKED", "Session is revoked or expired."));
      return;
    }

    req.auth = { userId, sessionId };
    next();
  };
}

export function getAuthPrincipal(req: Request): AuthPrincipal {
  if (!req.auth) {
    throw new UnauthorizedError("UNAUTHORIZED", "Authenticated principal missing.");
  }
  return req.auth;
}
