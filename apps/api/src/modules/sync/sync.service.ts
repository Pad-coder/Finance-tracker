import { addCalendarDays, parseCalendarDateString, toIstCalendarDate } from "@rupee-ledger/shared";
import { AppError, ValidationError } from "../../common/errors/app-error.js";
import { SyncRepository, type CursorBoundary } from "./sync.repository.js";
import type { SyncPullQuery } from "./sync.schema.js";
import {
  SYNC_ENTITIES,
  type DecodedSyncCursor,
  type SyncEntity,
  type SyncPullResponse,
  type SyncSliceResult,
} from "./sync.types.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TX_WINDOW_DAYS = 180;
export const SYNC_SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000;
const SYNC_SNAPSHOT_MAX_FUTURE_SKEW_MS = 5 * 1000;

function encodeSyncCursor(cursor: DecodedSyncCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeSyncCursor(token: string, expectedEntity: SyncEntity): DecodedSyncCursor {
  try {
    const parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    const obj = parsed as Record<string, unknown>;
    if (
      obj.v !== 1 ||
      typeof obj.e !== "string" ||
      typeof obj.t !== "string" ||
      typeof obj.i !== "string" ||
      typeof obj.s !== "string" ||
      typeof obj.g !== "string"
    ) {
      throw new Error("missing fields");
    }
    if (obj.e !== expectedEntity) {
      throw new AppError(
        400,
        "INVALID_SYNC_CURSOR",
        `Cursor for "${expectedEntity}" cannot be used from entity "${obj.e}".`,
      );
    }
    if (!UUID_REGEX.test(obj.i) || !UUID_REGEX.test(obj.g)) {
      throw new Error("invalid uuid");
    }
    const tDate = new Date(obj.t);
    const sDate = new Date(obj.s);
    if (Number.isNaN(tDate.getTime()) || Number.isNaN(sDate.getTime())) {
      throw new Error("invalid date");
    }
    return {
      v: 1,
      e: expectedEntity,
      t: obj.t,
      i: obj.i,
      s: obj.s,
      g: obj.g,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(
      400,
      "INVALID_SYNC_CURSOR",
      `Malformed sync cursor for entity "${expectedEntity}".`,
    );
  }
}

export class SyncService {
  constructor(private readonly repo: SyncRepository) {}

  async pull(userId: string, query: SyncPullQuery): Promise<SyncPullResponse> {
    const { generationId, serverNow } = await this.repo.getSyncMetadata();

    if (query.generationId && query.generationId !== generationId) {
      throw new AppError(
        409,
        "SYNC_GENERATION_MISMATCH",
        "Database restore generation changed. Reset local cursors and perform a full sync.",
        { restoreGenerationId: generationId },
      );
    }

    let snapshotAt = serverNow;
    if (query.snapshotAt) {
      const requestedSnapshot = new Date(query.snapshotAt);
      if (requestedSnapshot.getTime() > serverNow.getTime() + SYNC_SNAPSHOT_MAX_FUTURE_SKEW_MS) {
        throw new ValidationError("snapshotAt cannot be in the future.");
      }
      if (serverNow.getTime() - requestedSnapshot.getTime() > SYNC_SNAPSHOT_MAX_AGE_MS) {
        throw new AppError(
          400,
          "SYNC_CURSOR_EXPIRED",
          "Sync snapshot window has expired. Restart pagination with a fresh snapshot.",
          { serverTime: serverNow.toISOString(), restoreGenerationId: generationId },
        );
      }
      snapshotAt = requestedSnapshot;
    }

    const snapshotAtIso = snapshotAt.toISOString();
    const todayIst = toIstCalendarDate(serverNow);
    const txSinceDate = query.txSinceDate
      ? parseCalendarDateString(query.txSinceDate)
      : addCalendarDays(todayIst, -DEFAULT_TX_WINDOW_DAYS);
    const txWindowStartDateIst = txSinceDate.toISOString().slice(0, 10);

    const requestedEntities: SyncEntity[] = query.entities ?? [...SYNC_ENTITIES];
    const limit = query.limit;
    const slices: Partial<Record<SyncEntity, SyncSliceResult>> = {};

    const fetchEntity = async (entity: SyncEntity) => {
      const rawToken = query.cursors?.[entity] ?? null;
      let cursor: CursorBoundary | null = null;
      if (rawToken) {
        const decoded = decodeSyncCursor(rawToken, entity);
        if (decoded.g !== generationId) {
          throw new AppError(
            409,
            "SYNC_GENERATION_MISMATCH",
            "Database restore generation changed. Reset local cursors and perform a full sync.",
            { restoreGenerationId: generationId },
          );
        }
        const cursorSnapshotDate = new Date(decoded.s);
        if (
          !query.snapshotAt &&
          serverNow.getTime() - cursorSnapshotDate.getTime() > SYNC_SNAPSHOT_MAX_AGE_MS
        ) {
          throw new AppError(
            400,
            "SYNC_CURSOR_EXPIRED",
            "Sync cursor snapshot has expired. Restart pagination with a fresh snapshot.",
            { serverTime: serverNow.toISOString(), restoreGenerationId: generationId },
          );
        }
        cursor = {
          cursorTime: new Date(decoded.t),
          cursorId: decoded.i,
        };
      }

      const params = { userId, snapshotAt, cursor, limit, txSinceDate };
      let rows: Array<
        Record<string, unknown> & { id: string; updatedAt: string; createdAt: string }
      >;

      switch (entity) {
        case "accounts":
          rows = await this.repo.pullAccounts(params);
          break;
        case "creditCards":
          rows = await this.repo.pullCreditCards(params);
          break;
        case "statements":
          rows = await this.repo.pullStatements(params);
          break;
        case "categories":
          rows = await this.repo.pullCategories(params);
          break;
        case "savingsGoals":
          rows = await this.repo.pullSavingsGoals(params);
          break;
        case "transactions":
          rows = await this.repo.pullTransactions(params);
          break;
        case "budgets":
          rows = await this.repo.pullBudgets(params);
          break;
        case "emis":
          rows = await this.repo.pullEmiPlans(params);
          break;
        case "subscriptions":
          rows = await this.repo.pullSubscriptions(params);
          break;
        case "reminders":
          rows = await this.repo.pullReminders(params);
          break;
      }

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const lastItem = items[items.length - 1];
      const nextCursor = lastItem
        ? encodeSyncCursor({
            v: 1,
            e: entity,
            t: entity === "transactions" ? lastItem.createdAt : lastItem.updatedAt,
            i: lastItem.id,
            s: snapshotAtIso,
            g: generationId,
          })
        : rawToken;

      slices[entity] = { items, nextCursor, hasMore };
    };

    await Promise.all(requestedEntities.map((entity) => fetchEntity(entity)));

    return {
      serverTime: serverNow.toISOString(),
      snapshotAt: snapshotAtIso,
      restoreGenerationId: generationId,
      txWindowStartDateIst,
      limit,
      slices,
    };
  }
}
