import type { AuthenticatedClient } from "../api/auth-interceptor";
import { OutboxRepository, type OutboxRow } from "../db/repositories/outbox.repo";
import { classifySyncError, computeBackoffDelayMs } from "./conflict";

/**
 * Explicit mutation-type -> reference-field mapping for safe local-to-server ID remapping.
 * Never performs blind JSON string replacement.
 */
export interface IdRemapRule {
  field: string;
  entityType: string;
}

export const MUTATION_ID_REMAP_RULES: Record<string, readonly IdRemapRule[]> = {
  "transaction.income": [
    { field: "accountId", entityType: "account" },
    { field: "categoryId", entityType: "category" },
  ],
  "transaction.expense": [
    { field: "accountId", entityType: "account" },
    { field: "categoryId", entityType: "category" },
  ],
  "transaction.transfer": [
    { field: "fromAccountId", entityType: "account" },
    { field: "toAccountId", entityType: "account" },
  ],
  "transaction.refund": [
    { field: "accountId", entityType: "account" },
    { field: "categoryId", entityType: "category" },
    { field: "originalEntryId", entityType: "transaction" },
  ],
  "transaction.adjustment": [{ field: "accountId", entityType: "account" }],
  "creditCard.purchase": [{ field: "categoryId", entityType: "category" }],
  "creditCard.payment": [{ field: "bankAccountId", entityType: "account" }],
  "budget.create": [{ field: "categoryId", entityType: "category" }],
  "savingsGoal.create": [{ field: "linkedAccountId", entityType: "account" }],
  "savingsGoal.allocate": [{ field: "bankAccountId", entityType: "account" }],
  "subscription.create": [
    { field: "categoryId", entityType: "category" },
    { field: "bankAccountId", entityType: "account" },
    { field: "creditCardId", entityType: "creditCard" },
  ],
  "importCandidate.confirm": [
    { field: "bankAccountId", entityType: "account" },
    { field: "toBankAccountId", entityType: "account" },
    { field: "creditCardId", entityType: "creditCard" },
    { field: "categoryId", entityType: "category" },
    { field: "originalTransactionId", entityType: "transaction" },
  ],
  "importCandidate.edit": [
    { field: "bankAccountId", entityType: "account" },
    { field: "toBankAccountId", entityType: "account" },
    { field: "creditCardId", entityType: "creditCard" },
    { field: "categoryId", entityType: "category" },
    { field: "originalTransactionId", entityType: "transaction" },
  ],
  "importCandidate.link": [{ field: "existingEntryId", entityType: "transaction" }],
};

export interface OutboxEnqueueInput {
  clientMutationId: string;
  userId: string;
  mutationType: string;
  entityType: string;
  httpMethod: "POST" | "PATCH" | "PUT" | "DELETE";
  endpoint: string;
  payload: Record<string, unknown>;
  localEntityId?: string | null;
  dependsOnMutationId?: string | null;
}

export interface OutboxProcessSummary {
  acknowledged: number;
  retried: number;
  failedPermanent: number;
  blockedDependents: number;
  stoppedOnAuthFailure: boolean;
  stoppedOnRetryable: boolean;
  recoveredStale: number;
}

export interface OutboxProcessorOptions {
  outboxRepo: OutboxRepository;
  authClient: AuthenticatedClient;
  workerId?: string;
  leaseDurationMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  randomFn?: () => number;
  nowFn?: () => Date;
}

function extractServerId(responseData: unknown): string | null {
  if (!responseData || typeof responseData !== "object") {
    return null;
  }
  const obj = responseData as Record<string, unknown>;
  if (typeof obj.id === "string" && obj.id.length > 0) {
    return obj.id;
  }
  // Some wrapped endpoints return { entry: { id } }, { budget: { id } }, etc.
  for (const key of ["entry", "card", "budget", "goal", "subscription", "reminder", "plan"]) {
    const nested = obj[key];
    if (nested && typeof nested === "object") {
      const id = (nested as Record<string, unknown>).id;
      if (typeof id === "string" && id.length > 0) {
        return id;
      }
    }
  }
  return null;
}

export function createOutboxService(options: OutboxProcessorOptions) {
  const {
    outboxRepo,
    authClient,
    workerId = "mobile-sync-worker",
    leaseDurationMs = 120_000,
    baseBackoffMs = 5_000,
    maxBackoffMs = 15 * 60 * 1000,
    randomFn,
    nowFn = () => new Date(),
  } = options;

  async function enqueue(input: OutboxEnqueueInput): Promise<OutboxRow> {
    return outboxRepo.insert({
      clientMutationId: input.clientMutationId,
      userId: input.userId,
      mutationType: input.mutationType,
      entityType: input.entityType,
      httpMethod: input.httpMethod,
      endpoint: input.endpoint,
      payloadJson: JSON.stringify(input.payload),
      localEntityId: input.localEntityId ?? null,
      dependsOnMutationId: input.dependsOnMutationId ?? null,
    });
  }

  async function remapKnownIds(
    userId: string,
    row: OutboxRow,
  ): Promise<{ endpoint: string; payload: Record<string, unknown> }> {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const rules = MUTATION_ID_REMAP_RULES[row.mutation_type] ?? [];

    for (const rule of rules) {
      const val = payload[rule.field];
      if (typeof val === "string" && val.length > 0) {
        const mapped = await outboxRepo.resolveServerId(userId, rule.entityType, val);
        if (mapped) {
          payload[rule.field] = mapped;
        }
      }
    }

    let endpoint = row.endpoint;
    if (row.mutation_type === "creditCard.purchase" || row.mutation_type === "creditCard.payment") {
      // Optional placeholder token pattern handled explicitly when caller provides local ID
      const cardMatch = /^\/api\/v1\/credit-cards\/([^/]+)\//.exec(endpoint);
      const maybeLocalCardId = cardMatch?.[1];
      if (maybeLocalCardId) {
        const mappedCardId = await outboxRepo.resolveServerId(
          userId,
          "creditCard",
          maybeLocalCardId,
        );
        if (mappedCardId) {
          endpoint = endpoint.replace(maybeLocalCardId, mappedCardId);
        }
      }
    } else if (row.mutation_type === "savingsGoal.allocate") {
      const goalMatch = /^\/api\/v1\/savings-goals\/([^/]+)\//.exec(endpoint);
      const maybeLocalGoalId = goalMatch?.[1];
      if (maybeLocalGoalId) {
        const mappedGoalId = await outboxRepo.resolveServerId(
          userId,
          "savingsGoal",
          maybeLocalGoalId,
        );
        if (mappedGoalId) {
          endpoint = endpoint.replace(maybeLocalGoalId, mappedGoalId);
        }
      }
    }

    return { endpoint, payload };
  }

  async function processQueue(userId: string): Promise<OutboxProcessSummary> {
    const now = nowFn();
    const recoveredStale = await outboxRepo.recoverStaleInFlight(userId, now.toISOString());

    const summary: OutboxProcessSummary = {
      acknowledged: 0,
      retried: 0,
      failedPermanent: 0,
      blockedDependents: 0,
      stoppedOnAuthFailure: false,
      stoppedOnRetryable: false,
      recoveredStale,
    };

    while (true) {
      const tickNow = nowFn();
      const leaseExpires = new Date(tickNow.getTime() + leaseDurationMs).toISOString();
      const row = await outboxRepo.claimNextEligible(
        userId,
        workerId,
        tickNow.toISOString(),
        leaseExpires,
      );
      if (!row) {
        break;
      }

      try {
        const { endpoint, payload } = await remapKnownIds(userId, row);
        const responseData = await authClient.request<unknown>(endpoint, {
          method: row.http_method,
          body: row.http_method === "DELETE" ? undefined : payload,
          headers: {
            "Idempotency-Key": row.client_mutation_id,
          },
        });

        const serverId = extractServerId(responseData);
        await outboxRepo.markAcknowledged(
          userId,
          row.client_mutation_id,
          serverId,
          row.local_entity_id,
          row.entity_type,
          nowFn().toISOString(),
        );
        summary.acknowledged += 1;
      } catch (err) {
        const classified = classifySyncError(err);
        const failNow = nowFn();

        if (classified.disposition === "AUTH_FAILURE") {
          // Put back into PENDING so it resumes cleanly after re-authentication
          await outboxRepo.markRetryWait(userId, row.client_mutation_id, {
            nextRetryAt: failNow.toISOString(),
            errorCategory: classified.category,
            errorCode: classified.code,
            errorMessage: classified.message,
            nowIso: failNow.toISOString(),
          });
          summary.stoppedOnAuthFailure = true;
          break;
        }

        if (classified.disposition === "RETRYABLE") {
          const delayMs = computeBackoffDelayMs(row.attempt_count, {
            baseDelayMs: baseBackoffMs,
            maxDelayMs: maxBackoffMs,
            retryAfterMs: classified.retryAfterMs,
            randomFn,
          });
          await outboxRepo.markRetryWait(userId, row.client_mutation_id, {
            nextRetryAt: new Date(failNow.getTime() + delayMs).toISOString(),
            errorCategory: classified.category,
            errorCode: classified.code,
            errorMessage: classified.message,
            nowIso: failNow.toISOString(),
          });
          summary.retried += 1;
          summary.stoppedOnRetryable = true;
          break;
        }

        const blocked = await outboxRepo.markFailedPermanentAndBlockDependents(
          userId,
          row.client_mutation_id,
          {
            errorCategory: classified.category,
            errorCode: classified.code,
            errorMessage: classified.message,
            nowIso: failNow.toISOString(),
          },
        );
        summary.failedPermanent += 1;
        summary.blockedDependents += blocked;
      }
    }

    return summary;
  }

  return {
    enqueue,
    processQueue,
  };
}

export type OutboxService = ReturnType<typeof createOutboxService>;
