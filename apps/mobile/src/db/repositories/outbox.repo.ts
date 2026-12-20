import type { SqliteExecutor } from "../types";

export type OutboxStatus =
  "PENDING" | "IN_FLIGHT" | "RETRY_WAIT" | "ACKNOWLEDGED" | "FAILED_PERMANENT";

export interface OutboxRow {
  client_mutation_id: string;
  user_id: string;
  seq: number;
  mutation_type: string;
  entity_type: string;
  http_method: "POST" | "PATCH" | "PUT" | "DELETE";
  endpoint: string;
  payload_json: string;
  local_entity_id: string | null;
  server_entity_id: string | null;
  depends_on_mutation_id: string | null;
  status: OutboxStatus;
  attempt_count: number;
  next_retry_at: string | null;
  claim_owner: string | null;
  lease_expires_at: string | null;
  error_category: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  blocked_by_mutation_id: string | null;
  created_at: string;
  updated_at: string;
}

export class OutboxRepository {
  constructor(private readonly db: SqliteExecutor) {}

  async getNextSequence(userId: string): Promise<number> {
    const row = await this.db.getFirstAsync<{ maxSeq: number | null }>(
      "SELECT MAX(seq) AS maxSeq FROM sync_outbox WHERE user_id = ?",
      [userId],
    );
    return (row?.maxSeq ?? 0) + 1;
  }

  async insert(row: {
    clientMutationId: string;
    userId: string;
    mutationType: string;
    entityType: string;
    httpMethod: "POST" | "PATCH" | "PUT" | "DELETE";
    endpoint: string;
    payloadJson: string;
    localEntityId?: string | null;
    dependsOnMutationId?: string | null;
  }): Promise<OutboxRow> {
    const now = new Date().toISOString();
    let seq = 1;

    await this.db.withTransactionAsync(async () => {
      seq = await this.getNextSequence(row.userId);
      await this.db.runAsync(
        `INSERT INTO sync_outbox (
          client_mutation_id, user_id, seq, mutation_type, entity_type,
          http_method, endpoint, payload_json, local_entity_id,
          depends_on_mutation_id, status, attempt_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`,
        [
          row.clientMutationId,
          row.userId,
          seq,
          row.mutationType,
          row.entityType,
          row.httpMethod,
          row.endpoint,
          row.payloadJson,
          row.localEntityId ?? null,
          row.dependsOnMutationId ?? null,
          now,
          now,
        ],
      );
    });

    const created = await this.getById(row.userId, row.clientMutationId);
    if (!created) {
      throw new Error("Failed to reload inserted outbox mutation.");
    }
    return created;
  }

  async getById(userId: string, clientMutationId: string): Promise<OutboxRow | null> {
    return this.db.getFirstAsync<OutboxRow>(
      "SELECT * FROM sync_outbox WHERE user_id = ? AND client_mutation_id = ?",
      [userId, clientMutationId],
    );
  }

  async listByUser(userId: string, statuses?: OutboxStatus[]): Promise<OutboxRow[]> {
    if (statuses && statuses.length > 0) {
      const placeholders = statuses.map(() => "?").join(", ");
      return this.db.getAllAsync<OutboxRow>(
        `SELECT * FROM sync_outbox WHERE user_id = ? AND status IN (${placeholders}) ORDER BY seq ASC`,
        [userId, ...statuses],
      );
    }
    return this.db.getAllAsync<OutboxRow>(
      "SELECT * FROM sync_outbox WHERE user_id = ? ORDER BY seq ASC",
      [userId],
    );
  }

  /**
   * Releases any IN_FLIGHT leases whose expiry has passed (crash/restart recovery).
   */
  async recoverStaleInFlight(userId: string, nowIso: string): Promise<number> {
    const res = await this.db.runAsync(
      `UPDATE sync_outbox
       SET status = 'PENDING',
           claim_owner = NULL,
           lease_expires_at = NULL,
           updated_at = ?
       WHERE user_id = ?
         AND status = 'IN_FLIGHT'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at <= ?`,
      [nowIso, userId, nowIso],
    );
    return res.changes;
  }

  /**
   * Atomically claims the next eligible FIFO mutation using a worker lease.
   */
  async claimNextEligible(
    userId: string,
    workerId: string,
    nowIso: string,
    leaseExpiresAtIso: string,
  ): Promise<OutboxRow | null> {
    let claimed: OutboxRow | null = null;

    await this.db.withTransactionAsync(async () => {
      const candidate = await this.db.getFirstAsync<OutboxRow>(
        `SELECT o.*
         FROM sync_outbox o
         LEFT JOIN sync_outbox dep
           ON dep.user_id = o.user_id
          AND dep.client_mutation_id = o.depends_on_mutation_id
         WHERE o.user_id = ?
           AND (
             o.status = 'PENDING'
             OR (o.status = 'RETRY_WAIT' AND (o.next_retry_at IS NULL OR o.next_retry_at <= ?))
           )
           AND (o.depends_on_mutation_id IS NULL OR dep.status = 'ACKNOWLEDGED')
         ORDER BY o.seq ASC
         LIMIT 1`,
        [userId, nowIso],
      );

      if (!candidate) {
        return;
      }

      const upd = await this.db.runAsync(
        `UPDATE sync_outbox
         SET status = 'IN_FLIGHT',
             claim_owner = ?,
             lease_expires_at = ?,
             attempt_count = attempt_count + 1,
             updated_at = ?
         WHERE user_id = ?
           AND client_mutation_id = ?
           AND status IN ('PENDING', 'RETRY_WAIT')`,
        [workerId, leaseExpiresAtIso, nowIso, userId, candidate.client_mutation_id],
      );

      if (upd.changes === 1) {
        claimed = await this.getById(userId, candidate.client_mutation_id);
      }
    });

    return claimed;
  }

  async markAcknowledged(
    userId: string,
    clientMutationId: string,
    serverEntityId: string | null,
    localEntityId: string | null,
    entityType: string,
    nowIso: string,
  ): Promise<void> {
    await this.db.withTransactionAsync(async () => {
      await this.db.runAsync(
        `UPDATE sync_outbox
         SET status = 'ACKNOWLEDGED',
             server_entity_id = ?,
             claim_owner = NULL,
             lease_expires_at = NULL,
             next_retry_at = NULL,
             error_category = NULL,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = ?
         WHERE user_id = ? AND client_mutation_id = ?`,
        [serverEntityId, nowIso, userId, clientMutationId],
      );

      if (localEntityId && serverEntityId) {
        await this.db.runAsync(
          `INSERT INTO local_id_mappings (user_id, entity_type, local_id, server_id, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, entity_type, local_id) DO UPDATE SET
             server_id = excluded.server_id`,
          [userId, entityType, localEntityId, serverEntityId, nowIso],
        );
      }
    });
  }

  async markRetryWait(
    userId: string,
    clientMutationId: string,
    params: {
      nextRetryAt: string;
      errorCategory: string;
      errorCode: string;
      errorMessage: string;
      nowIso: string;
    },
  ): Promise<void> {
    await this.db.runAsync(
      `UPDATE sync_outbox
       SET status = 'RETRY_WAIT',
           next_retry_at = ?,
           claim_owner = NULL,
           lease_expires_at = NULL,
           error_category = ?,
           last_error_code = ?,
           last_error_message = ?,
           updated_at = ?
       WHERE user_id = ? AND client_mutation_id = ?`,
      [
        params.nextRetryAt,
        params.errorCategory,
        params.errorCode,
        params.errorMessage,
        params.nowIso,
        userId,
        clientMutationId,
      ],
    );
  }

  async markFailedPermanentAndBlockDependents(
    userId: string,
    clientMutationId: string,
    params: {
      errorCategory: string;
      errorCode: string;
      errorMessage: string;
      nowIso: string;
    },
  ): Promise<number> {
    let blockedCount = 0;

    await this.db.withTransactionAsync(async () => {
      await this.db.runAsync(
        `UPDATE sync_outbox
         SET status = 'FAILED_PERMANENT',
             claim_owner = NULL,
             lease_expires_at = NULL,
             next_retry_at = NULL,
             error_category = ?,
             last_error_code = ?,
             last_error_message = ?,
             updated_at = ?
         WHERE user_id = ? AND client_mutation_id = ?`,
        [
          params.errorCategory,
          params.errorCode,
          params.errorMessage,
          params.nowIso,
          userId,
          clientMutationId,
        ],
      );

      // Transitively block any dependent mutations so they never post with invalid IDs
      const frontier = [clientMutationId];
      while (frontier.length > 0) {
        const parentId = frontier.shift()!;
        const children = await this.db.getAllAsync<{ client_mutation_id: string }>(
          `SELECT client_mutation_id
           FROM sync_outbox
           WHERE user_id = ?
             AND depends_on_mutation_id = ?
             AND status IN ('PENDING', 'RETRY_WAIT')`,
          [userId, parentId],
        );

        for (const child of children) {
          await this.db.runAsync(
            `UPDATE sync_outbox
             SET status = 'FAILED_PERMANENT',
                 error_category = 'DEPENDENCY_FAILED',
                 last_error_code = 'PARENT_MUTATION_FAILED',
                 last_error_message = ?,
                 blocked_by_mutation_id = ?,
                 updated_at = ?
             WHERE user_id = ? AND client_mutation_id = ?`,
            [
              `Blocked because prerequisite mutation ${parentId} failed permanently.`,
              parentId,
              params.nowIso,
              userId,
              child.client_mutation_id,
            ],
          );
          blockedCount += 1;
          frontier.push(child.client_mutation_id);
        }
      }
    });

    return blockedCount;
  }

  async resolveServerId(
    userId: string,
    entityType: string,
    localId: string,
  ): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ server_id: string }>(
      "SELECT server_id FROM local_id_mappings WHERE user_id = ? AND entity_type = ? AND local_id = ?",
      [userId, entityType, localId],
    );
    return row?.server_id ?? null;
  }
}
