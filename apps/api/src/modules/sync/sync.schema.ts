import { z } from "zod";
import { SYNC_ENTITIES, type SyncEntity } from "./sync.types.js";

const SYNC_ENTITY_SET = new Set<string>(SYNC_ENTITIES);

export const syncPullQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(500).default(200),
    entities: z
      .string()
      .trim()
      .min(1)
      .optional()
      .transform((val, ctx): SyncEntity[] | undefined => {
        if (!val) {
          return undefined;
        }
        const parts = val
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        if (parts.length === 0) {
          return undefined;
        }
        for (const p of parts) {
          if (!SYNC_ENTITY_SET.has(p)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Unknown sync entity "${p}". Allowed: ${SYNC_ENTITIES.join(", ")}.`,
            });
            return z.NEVER;
          }
        }
        return Array.from(new Set(parts)) as SyncEntity[];
      }),
    cursors: z
      .string()
      .optional()
      .transform((val, ctx): Partial<Record<SyncEntity, string | null>> | undefined => {
        if (!val) {
          return undefined;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(val);
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "cursors must be valid JSON.",
          });
          return z.NEVER;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "cursors must be a JSON object keyed by entity name.",
          });
          return z.NEVER;
        }
        const record = parsed as Record<string, unknown>;
        const out: Partial<Record<SyncEntity, string | null>> = {};
        for (const [k, v] of Object.entries(record)) {
          if (!SYNC_ENTITY_SET.has(k)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Unknown cursor entity key "${k}".`,
            });
            return z.NEVER;
          }
          if (v !== null && typeof v !== "string") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Cursor for "${k}" must be a string token or null.`,
            });
            return z.NEVER;
          }
          out[k as SyncEntity] = v;
        }
        return out;
      }),
    snapshotAt: z
      .string()
      .datetime({ offset: true, message: "snapshotAt must be a valid ISO-8601 timestamp." })
      .optional(),
    generationId: z.string().uuid({ message: "generationId must be a valid UUID." }).optional(),
    txSinceDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "txSinceDate must use YYYY-MM-DD format.")
      .optional(),
  })
  .strict();

export type SyncPullQuery = z.infer<typeof syncPullQuerySchema>;
