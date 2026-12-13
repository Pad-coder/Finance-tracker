import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type { LoginInput, RefreshInput, RegisterInput } from "./auth.schema.js";
import { AuthService } from "./auth.service.js";

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  register = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as RegisterInput;
    const userAgent = req.headers["user-agent"];
    const result = await this.authService.register(body, userAgent);
    sendSuccess(res, result, 201);
  };

  login = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as LoginInput;
    const userAgent = req.headers["user-agent"];
    const result = await this.authService.login(body, userAgent);
    sendSuccess(res, result, 200);
  };

  refresh = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as RefreshInput;
    const result = await this.authService.refresh(body);
    sendSuccess(res, result, 200);
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    const { userId, sessionId } = getAuthPrincipal(req);
    const result = await this.authService.logout(userId, sessionId);
    sendSuccess(res, result, 200);
  };

  logoutAll = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.authService.logoutAll(userId);
    sendSuccess(res, result, 200);
  };

  me = async (req: Request, res: Response): Promise<void> => {
    const { userId, sessionId } = getAuthPrincipal(req);
    const result = await this.authService.me(userId, sessionId);
    sendSuccess(res, result, 200);
  };
}
