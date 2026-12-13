import { z } from "zod";

export const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(120, "Full name cannot exceed 120 characters."),
  email: z.string().trim().toLowerCase().email("Valid email address is required.").max(255),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password cannot exceed 128 characters.")
    .regex(/[A-Za-z]/, "Password must include at least one letter.")
    .regex(/\d/, "Password must include at least one number."),
  deviceName: z.string().trim().max(120).optional(),
  devicePlatform: z.string().trim().max(32).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Valid email address is required.").max(255),
  password: z.string().min(1, "Password is required.").max(128),
  deviceName: z.string().trim().max(120).optional(),
  devicePlatform: z.string().trim().max(32).optional(),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(16, "Refresh token is required.").max(512),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
