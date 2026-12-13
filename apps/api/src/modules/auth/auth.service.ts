import type { User } from "@prisma/client";
import { SignJWT } from "jose";
import { ConflictError, NotFoundError, UnauthorizedError } from "../../common/errors/app-error.js";
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../../common/utils/crypto.js";
import { AuthRepository } from "./auth.repository.js";
import type { LoginInput, RefreshInput, RegisterInput } from "./auth.schema.js";

export interface SanitizedUser {
  id: string;
  fullName: string;
  email: string;
  currency: string;
  timezone: string;
  createdAt: string;
}

export interface AuthTokensResponse {
  user: SanitizedUser;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  sessionId: string;
}

// Precomputed valid Argon2id dummy hash used to prevent user-enumeration via timing on unknown emails
let dummyHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword("DummyPasswordForTimingProtection!2026");
  }
  return dummyHashPromise;
}

export function sanitizeUser(user: User): SanitizedUser {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    currency: user.currency,
    timezone: user.timezone,
    createdAt: user.createdAt.toISOString(),
  };
}

export class AuthService {
  private readonly jwtKey: Uint8Array;

  constructor(
    private readonly repo: AuthRepository,
    private readonly config: {
      jwtAccessSecret: string;
      jwtAccessTtlSeconds: number;
      refreshTokenTtlDays: number;
    },
  ) {
    this.jwtKey = new TextEncoder().encode(config.jwtAccessSecret);
  }

  private async signAccessToken(userId: string, sessionId: string): Promise<string> {
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(`${this.config.jwtAccessTtlSeconds}s`)
      .sign(this.jwtKey);
  }

  private computeRefreshExpiry(): Date {
    return new Date(Date.now() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  }

  async register(input: RegisterInput, userAgent?: string): Promise<AuthTokensResponse> {
    const existing = await this.repo.findUserByEmail(input.email);
    if (existing) {
      throw new ConflictError("EMAIL_ALREADY_EXISTS", "An account with this email already exists.");
    }

    const passwordHash = await hashPassword(input.password);
    const refreshToken = generateOpaqueToken(32);
    const refreshTokenHash = sha256Hex(refreshToken);

    const { user, sessionId } = await this.repo.registerUserWithDefaults({
      fullName: input.fullName,
      email: input.email,
      passwordHash,
      refreshTokenHash,
      expiresAt: this.computeRefreshExpiry(),
      deviceName: input.deviceName,
      devicePlatform: input.devicePlatform,
      userAgent,
    });

    const accessToken = await this.signAccessToken(user.id, sessionId);

    return {
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      sessionId,
    };
  }

  async login(input: LoginInput, userAgent?: string): Promise<AuthTokensResponse> {
    const user = await this.repo.findUserByEmail(input.email);
    if (!user) {
      const dummy = await getDummyPasswordHash();
      await verifyPassword(dummy, input.password);
      throw new UnauthorizedError("INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const valid = await verifyPassword(user.passwordHash, input.password);
    if (!valid) {
      throw new UnauthorizedError("INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const refreshToken = generateOpaqueToken(32);
    const refreshTokenHash = sha256Hex(refreshToken);

    const session = await this.repo.createSession({
      userId: user.id,
      refreshTokenHash,
      expiresAt: this.computeRefreshExpiry(),
      deviceName: input.deviceName,
      devicePlatform: input.devicePlatform,
      userAgent,
    });

    const accessToken = await this.signAccessToken(user.id, session.id);

    return {
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      sessionId: session.id,
    };
  }

  async refresh(input: RefreshInput): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
    sessionId: string;
  }> {
    const presentedTokenHash = sha256Hex(input.refreshToken);
    const newRefreshToken = generateOpaqueToken(32);
    const newRefreshTokenHash = sha256Hex(newRefreshToken);

    const result = await this.repo.rotateRefreshToken({
      presentedTokenHash,
      newRefreshTokenHash,
      newExpiresAt: this.computeRefreshExpiry(),
    });

    if (result.status === "REUSE_DETECTED") {
      throw new UnauthorizedError(
        "REFRESH_TOKEN_REUSE_DETECTED",
        "Refresh token reuse detected. The session has been revoked.",
      );
    }

    if (result.status === "REVOKED_OR_EXPIRED") {
      throw new UnauthorizedError("SESSION_REVOKED", "Session is revoked or expired.");
    }

    if (result.status === "INVALID") {
      throw new UnauthorizedError("INVALID_REFRESH_TOKEN", "Invalid refresh token.");
    }

    const accessToken = await this.signAccessToken(result.userId, result.sessionId);

    return {
      accessToken,
      refreshToken: newRefreshToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      sessionId: result.sessionId,
    };
  }

  async logout(userId: string, sessionId: string): Promise<{ revoked: true }> {
    await this.repo.revokeSession(userId, sessionId, "USER_LOGOUT");
    return { revoked: true };
  }

  async logoutAll(userId: string): Promise<{ revokedSessionsCount: number }> {
    const count = await this.repo.revokeAllSessions(userId, "USER_LOGOUT_ALL");
    return { revokedSessionsCount: count };
  }

  async me(userId: string, sessionId: string): Promise<{ user: SanitizedUser; sessionId: string }> {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new NotFoundError("User not found.");
    }
    return { user: sanitizeUser(user), sessionId };
  }
}
