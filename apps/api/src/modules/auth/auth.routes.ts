import { Router, type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { validateBody } from "../../middleware/validate.js";
import { AuthController } from "./auth.controller.js";
import { loginSchema, refreshSchema, registerSchema } from "./auth.schema.js";

export function createAuthRouter(
  controller: AuthController,
  requireAuth: RequestHandler,
  authRateLimitMax = 30,
): Router {
  const router = Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: authRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many authentication requests. Please try again later.",
      },
    },
  });

  router.post("/register", authLimiter, validateBody(registerSchema), controller.register);
  router.post("/login", authLimiter, validateBody(loginSchema), controller.login);
  router.post("/refresh", authLimiter, validateBody(refreshSchema), controller.refresh);
  router.post("/logout", requireAuth, controller.logout);
  router.post("/logout-all", requireAuth, controller.logoutAll);
  router.get("/me", requireAuth, controller.me);

  return router;
}
