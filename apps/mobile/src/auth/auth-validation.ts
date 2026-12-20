import { z } from "zod";

export const loginFormSchema = z.object({
  email: z.string().trim().toLowerCase().email("Please enter a valid email address.").max(255),
  password: z.string().min(1, "Password is required.").max(128),
});

export const registerFormSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(120, "Full name cannot exceed 120 characters."),
  email: z.string().trim().toLowerCase().email("Please enter a valid email address.").max(255),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password cannot exceed 128 characters.")
    .regex(/[A-Za-z]/, "Password must include at least one letter.")
    .regex(/\d/, "Password must include at least one number."),
});

export const authUserSchema = z.object({
  id: z.string().uuid(),
  fullName: z.string(),
  email: z.string().email(),
  currency: z.string(),
  timezone: z.string(),
  createdAt: z.string(),
});

export const authTokensResponseSchema = z.object({
  user: authUserSchema,
  accessToken: z.string().min(1),
  refreshToken: z.string().min(16),
  expiresInSeconds: z.number().int().positive(),
  sessionId: z.string().uuid(),
});

export const refreshResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(16),
  expiresInSeconds: z.number().int().positive(),
  sessionId: z.string().uuid(),
});

export const meResponseSchema = z.object({
  user: authUserSchema,
  sessionId: z.string().uuid(),
});

export type LoginFormInput = z.infer<typeof loginFormSchema>;
export type RegisterFormInput = z.infer<typeof registerFormSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type AuthTokensResponse = z.infer<typeof authTokensResponseSchema>;
export type RefreshResponse = z.infer<typeof refreshResponseSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
