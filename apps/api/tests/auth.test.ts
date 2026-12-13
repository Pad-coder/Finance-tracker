import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanTestDatabase, createTestContext, type TestContext } from "./helpers/test-db.js";

describe("Authentication & Session Security (PostgreSQL Integration)", () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await cleanTestDatabase(ctx.db);
  });

  afterAll(async () => {
    await ctx.db.disconnect();
  });

  it("registers a new user, hashes password with Argon2id, and seeds default categories & equity accounts", async () => {
    const res = await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Aarav Sharma",
      email: "  Aarav@Example.com ",
      password: "SecurePassword1",
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.email).toBe("aarav@example.com");
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.accessToken).toBeTypeOf("string");
    expect(res.body.data.refreshToken).toBeTypeOf("string");

    const dbUser = await ctx.db.prisma.user.findUniqueOrThrow({
      where: { id: res.body.data.user.id },
    });
    expect(dbUser.passwordHash.startsWith("$argon2id$")).toBe(true);

    const categories = await ctx.db.prisma.category.findMany({
      where: { userId: dbUser.id },
    });
    expect(categories.length).toBe(20); // 14 expense + 6 income

    const equityAccounts = await ctx.db.prisma.ledgerAccount.findMany({
      where: { userId: dbUser.id, type: "EQUITY" },
    });
    expect(equityAccounts.length).toBe(2);
  });

  it("rejects duplicate email registration and weak passwords", async () => {
    await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Aarav",
      email: "aarav@example.com",
      password: "SecurePassword1",
    });

    const dupRes = await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Aarav Copy",
      email: "AARAV@example.com",
      password: "SecurePassword1",
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("EMAIL_ALREADY_EXISTS");

    const weakRes = await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Weak",
      email: "weak@example.com",
      password: "short",
    });
    expect(weakRes.status).toBe(400);
    expect(weakRes.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("logs in with valid credentials and returns generic error on wrong password or unknown email", async () => {
    await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Priya Nair",
      email: "priya@example.com",
      password: "SecurePassword1",
    });

    const okLogin = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "priya@example.com",
      password: "SecurePassword1",
      deviceName: "OnePlus 12",
      devicePlatform: "android",
    });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.data.accessToken).toBeTypeOf("string");
    expect(okLogin.body.data.refreshToken).toBeTypeOf("string");

    const storedSession = await ctx.db.prisma.session.findUniqueOrThrow({
      where: { id: okLogin.body.data.sessionId },
    });
    expect(storedSession.refreshTokenHash).not.toBe(okLogin.body.data.refreshToken);
    expect(storedSession.refreshTokenHash).toHaveLength(64);

    const wrongPwd = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "priya@example.com",
      password: "WrongPassword1",
    });
    const unknownEmail = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "nobody@example.com",
      password: "WrongPassword1",
    });

    expect(wrongPwd.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPwd.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(unknownEmail.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(wrongPwd.body.error.message).toBe(unknownEmail.body.error.message);
  });

  it("rotates refresh tokens atomically and revokes session on reuse attack", async () => {
    const reg = await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Vikram",
      email: "vikram@example.com",
      password: "SecurePassword1",
    });
    const token1 = reg.body.data.refreshToken as string;
    const accessToken1 = reg.body.data.accessToken as string;

    // First rotation succeeds
    const refresh1 = await request(ctx.app).post("/api/v1/auth/refresh").send({
      refreshToken: token1,
    });
    expect(refresh1.status).toBe(200);
    const token2 = refresh1.body.data.refreshToken as string;
    const accessToken2 = refresh1.body.data.accessToken as string;
    expect(token2).not.toBe(token1);

    // Replay old token1 -> reuse detected -> revokes entire session
    const replayRes = await request(ctx.app).post("/api/v1/auth/refresh").send({
      refreshToken: token1,
    });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error.code).toBe("REFRESH_TOKEN_REUSE_DETECTED");

    // Subsequent refresh with token2 fails because session was revoked
    const afterReuse = await request(ctx.app).post("/api/v1/auth/refresh").send({
      refreshToken: token2,
    });
    expect(afterReuse.status).toBe(401);
    expect(afterReuse.body.error.code).toBe("SESSION_REVOKED");

    // Existing access tokens bound to the revoked session are immediately rejected
    const me1 = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessToken1}`);
    const me2 = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessToken2}`);
    expect(me1.status).toBe(401);
    expect(me2.status).toBe(401);
  });

  it("rejects access tokens immediately after logout and logout-all", async () => {
    const reg = await request(ctx.app).post("/api/v1/auth/register").send({
      fullName: "Sneha",
      email: "sneha@example.com",
      password: "SecurePassword1",
    });
    const accessA = reg.body.data.accessToken as string;

    const loginB = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "sneha@example.com",
      password: "SecurePassword1",
    });
    const accessB = loginB.body.data.accessToken as string;

    const loginC = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "sneha@example.com",
      password: "SecurePassword1",
    });
    const accessC = loginC.body.data.accessToken as string;

    // Logout session A only
    const logoutRes = await request(ctx.app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${accessA}`);
    expect(logoutRes.status).toBe(200);

    const meA = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessA}`);
    expect(meA.status).toBe(401);
    expect(meA.body.error.code).toBe("SESSION_REVOKED");

    // Session B still works
    const meB = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessB}`);
    expect(meB.status).toBe(200);

    // Logout all via session B -> revokes B and C
    const logoutAllRes = await request(ctx.app)
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${accessB}`);
    expect(logoutAllRes.status).toBe(200);
    expect(logoutAllRes.body.data.revokedSessionsCount).toBe(2);

    const meC = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessC}`);
    expect(meC.status).toBe(401);
  });
});
