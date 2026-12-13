import { z } from "zod";

export const createCategorySchema = z.object({
  name: z.string().trim().min(1, "Category name is required.").max(80),
  kind: z.enum(["INCOME", "EXPENSE"]),
  icon: z.string().trim().max(40).optional(),
  colorHex: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, "colorHex must be a 6-digit hex color like #2E7D32.")
    .optional(),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  icon: z.union([z.string().trim().max(40), z.null()]).optional(),
  colorHex: z
    .union([
      z
        .string()
        .trim()
        .regex(/^#[0-9A-Fa-f]{6}$/, "colorHex must be a 6-digit hex color."),
      z.null(),
    ])
    .optional(),
  isArchived: z.boolean().optional(),
});

export const listCategoriesQuerySchema = z.object({
  kind: z.enum(["INCOME", "EXPENSE"]).optional(),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type ListCategoriesQuery = z.infer<typeof listCategoriesQuerySchema>;
