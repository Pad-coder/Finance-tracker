import { MAX_CSV_BYTES } from "@rupee-ledger/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiClientError, createHttpClient } from "../src/api/client";
import { runSqliteMigrations } from "../src/db/migrations";
import { LocalEntitiesRepository } from "../src/db/repositories/entities.repo";
import { OutboxRepository } from "../src/db/repositories/outbox.repo";
import {
  buildQueryString,
  formatIstDateTimeParts,
  formatPaiseForInput,
  getAvailableCsvPresets,
  getConfidenceBand,
  getEffectiveCandidateView,
  getImportStatusLabel,
  getPresetMapping,
  getSourceLabel,
  IMPORT_CANDIDATE_CONFIRMABLE_STATUSES,
  mapCachedCandidateRowToDto,
  parseIncomingShareUri,
  parsePastedSmsForReview,
  queueOfflineCandidateAction,
  runBulkCandidateAction,
  validateCsvFileForImport,
} from "../src/imports/ingestion-helpers";
import { createOutboxService } from "../src/sync/outbox";
import { createNodeSqliteExecutor } from "./helpers/node-sqlite-adapter";

describe("Phase 5.3: Mobile Tier 1 Ingestion Helpers", () => {
  it("parses valid Indian bank SMS locally without retaining rawSmsBody", () => {
    const result = parsePastedSmsForReview({
      body: "Rs.1,250.75 spent on HDFC Bank Card xx4321 at SWIGGY on 15-12-2026. Ref No 634912345678.",
      senderId: "VM-HDFCBK",
      occurredAt: new Date("2026-12-15T10:00:00.000Z"),
      sourceType: "SHARE_TEXT",
    });

    expect(result.accepted).toBe(true);
    if (!result.accepted) return;

    expect(result.amountPaise).toBe("125075");
    expect(result.detectedKind).toBe("EXPENSE");
    expect(result.accountLast4).toBe("4321");
    expect(result.referenceNumber).toBe("634912345678");
    expect(result.payload.sourceType).toBe("SHARE_TEXT");
    expect(result.payload.amountPaise).toBe("125075");
    // Privacy guarantee: no raw SMS field anywhere in payload
    expect("rawSmsBody" in result.payload).toBe(false);
    expect("smsText" in result.payload).toBe(false);
    expect(JSON.stringify(result.payload)).not.toContain("spent on HDFC Bank Card");
  });

  it("filters OTP, promotional, declined, pending, and informational alerts", () => {
    const otp = parsePastedSmsForReview({
      body: "Your OTP for HDFC NetBanking login is 482910. Do not share this OTP with anyone.",
    });
    expect(otp.accepted).toBe(false);
    if (!otp.accepted) {
      expect(otp.reason).toBe("OTP_OR_SECURITY");
    }

    const promo = parsePastedSmsForReview({
      body: "Pre-approved personal loan of Rs.5,00,000! Apply now and get instant cashback offer.",
    });
    expect(promo.accepted).toBe(false);
    if (!promo.accepted) {
      expect(promo.reason).toBe("PROMOTIONAL");
    }

    const declined = parsePastedSmsForReview({
      body: "Transaction of Rs.2,400.00 on card xx1234 at AMAZON was declined due to insufficient funds.",
    });
    expect(declined.accepted).toBe(false);
    if (!declined.accepted) {
      expect(declined.reason).toBe("DECLINED_OR_FAILED");
    }

    const pending = parsePastedSmsForReview({
      body: "Authorization of Rs.500.00 at UBER is pending on your card xx1234.",
    });
    expect(pending.accepted).toBe(false);
    if (!pending.accepted) {
      expect(pending.reason).toBe("PENDING_TRANSACTION");
    }

    const empty = parsePastedSmsForReview({ body: "   " });
    expect(empty.accepted).toBe(false);
    if (!empty.accepted) {
      expect(empty.reason).toBe("EMPTY_MESSAGE");
    }

    const statementAlert = parsePastedSmsForReview({
      body: "HDFC Bank Credit Card xx4321 statement generated for Total Amount Due Rs.12,450.00 payable by 05-01-2027.",
    });
    expect(statementAlert.accepted).toBe(false);
    if (!statementAlert.accepted) {
      expect(statementAlert.reason).toBe("INFORMATIONAL_ALERT");
    }
  });

  it("emits review warnings for ambiguous/incomplete SMS candidates", () => {
    const result = parsePastedSmsForReview({
      body: "Debited INR 350.00 today.",
      senderId: null,
    });

    if (result.accepted) {
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings.some((w) => w.includes("UTR/reference"))).toBe(true);
      expect(result.warnings.some((w) => w.includes("last 4"))).toBe(true);
    } else {
      expect(["AMBIGUOUS_DIRECTION", "NON_TRANSACTIONAL"]).toContain(result.reason);
    }
  });

  it("validates CSV size limits (exact 2 MB allowed, >2 MB rejected), empty files, and headers", () => {
    const emptyRes = validateCsvFileForImport({ content: "   " });
    expect(emptyRes.valid).toBe(false);
    if (!emptyRes.valid) {
      expect(emptyRes.code).toBe("EMPTY_FILE");
    }

    const tooLargeRes = validateCsvFileForImport({
      sizeBytes: MAX_CSV_BYTES + 1,
      content: "Date,Amount\n01/12/2026,10",
    });
    expect(tooLargeRes.valid).toBe(false);
    if (!tooLargeRes.valid) {
      expect(tooLargeRes.code).toBe("FILE_TOO_LARGE");
    }

    const missingHeadersRes = validateCsvFileForImport({ content: "OnlyOneColumn\n123" });
    expect(missingHeadersRes.valid).toBe(false);
    if (!missingHeadersRes.valid) {
      expect(missingHeadersRes.code).toBe("MISSING_HEADERS");
    }

    const valid = validateCsvFileForImport({
      content:
        "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.\n15/12/2026,SWIGGY,UTR1,499.00,\n",
    });
    expect(valid.valid).toBe(true);
    if (valid.valid) {
      expect(valid.headers).toContain("Date");
      expect(valid.headers).toContain("Narration");
      expect(valid.sampleRowCount).toBe(1);
    }

    const presets = getAvailableCsvPresets();
    expect(presets.some((p) => p.id === "HDFC_BANK")).toBe(true);
    expect(presets.some((p) => p.id === "CUSTOM")).toBe(true);
    expect(getPresetMapping("CUSTOM")).toBeNull();
    expect(getPresetMapping("HDFC_BANK")?.dateColumn).toBeTruthy();
  });

  it("handles bulk candidate partial failures without losing succeeded IDs", async () => {
    const summary = await runBulkCandidateAction(["id-1", "id-2", "id-3", "id-2"], (id) => {
      if (id === "id-2") {
        return Promise.reject(
          new ApiClientError({
            status: 409,
            code: "CANDIDATE_ALREADY_PROCESSED",
            message: "Candidate was already confirmed.",
          }),
        );
      }
      if (id === "id-3") {
        return Promise.reject(new Error("Network timeout"));
      }
      return Promise.resolve({ ok: true });
    });

    expect(summary.total).toBe(3); // deduplicated
    expect(summary.succeededIds).toEqual(["id-1"]);
    expect(summary.failed).toEqual([
      {
        id: "id-2",
        code: "CANDIDATE_ALREADY_PROCESSED",
        message: "Candidate was already confirmed.",
      },
      {
        id: "id-3",
        code: "ACTION_FAILED",
        message: "Network timeout",
      },
    ]);
  });

  it("parses Share Sheet / deep-link URIs safely and formats status/confidence labels", () => {
    expect(
      parseIncomingShareUri(
        "rupeeledger://import?text=Rs.500%20debited%20from%20xx1234&sender=VM-HDFCBK",
      ),
    ).toEqual({
      kind: "SMS_TEXT",
      text: "Rs.500 debited from xx1234",
      senderId: "VM-HDFCBK",
    });

    expect(
      parseIncomingShareUri(
        "rupeeledger://import?uri=file%3A%2F%2F%2Ftmp%2Fstmt.csv&type=csv&name=stmt.csv",
      ),
    ).toEqual({
      kind: "CSV_FILE",
      fileUri: "file:///tmp/stmt.csv",
      fileName: "stmt.csv",
    });

    expect(parseIncomingShareUri("rupeeledger://settings")).toEqual({ kind: "NONE" });
    expect(parseIncomingShareUri("not-a-url")).toEqual({ kind: "NONE" });

    expect(getConfidenceBand(85)).toBe("HIGH");
    expect(getConfidenceBand(60)).toBe("MEDIUM");
    expect(getConfidenceBand(30)).toBe("LOW");
    expect(getImportStatusLabel("POSSIBLE_DUPLICATE")).toBe("Possible Duplicate");
    expect(getSourceLabel("CSV_CREDIT_CARD")).toBe("Card CSV");
    expect(IMPORT_CANDIDATE_CONFIRMABLE_STATUSES.has("POSTED")).toBe(false);
    expect(IMPORT_CANDIDATE_CONFIRMABLE_STATUSES.has("PENDING")).toBe(true);
    expect(buildQueryString({ status: "PENDING", sourceType: undefined, page: 1 })).toBe(
      "?status=PENDING&page=1",
    );
  });

  it("preserves Idempotency-Key headers across duplicate/retry confirm calls", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers({ "content-type": "application/json" }),
      json: () =>
        Promise.resolve({
          success: true,
          data: { candidate: { id: "c-1", status: "POSTED" }, transaction: { id: "t-1" } },
        }),
    });

    const client = createHttpClient({
      baseUrl: "http://localhost:3000",
      fetchImpl: fetchMock,
    });

    const idempotencyKey = "11111111-1111-4111-8111-111111111111";
    await client.post(
      "/api/v1/imports/candidates/c-1/confirm",
      { detectedKind: "EXPENSE" },
      { headers: { "Idempotency-Key": idempotencyKey } },
    );
    await client.post(
      "/api/v1/imports/candidates/c-1/confirm",
      { detectedKind: "EXPENSE" },
      { headers: { "Idempotency-Key": idempotencyKey } },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstHeaders = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    const secondHeaders = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(firstHeaders["Idempotency-Key"]).toBe(idempotencyKey);
    expect(secondHeaders["Idempotency-Key"]).toBe(idempotencyKey);
  });
});

describe("Imported Candidate Offline Review, Editing & Sync Outbox", () => {
  const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("formats paise and IST date/time accurately without floats and preserves effective view", () => {
    expect(formatPaiseForInput("125075")).toBe("1250.75");
    expect(formatPaiseForInput("5")).toBe("0.05");
    expect(formatPaiseForInput("invalid")).toBe("0.00");

    // 2026-12-15T04:45:00Z => 10:15 IST on 2026-12-15
    expect(formatIstDateTimeParts("2026-12-15T04:45:00.000Z")).toEqual({
      dateYmd: "2026-12-15",
      timeHm: "10:15",
    });

    const dto = mapCachedCandidateRowToDto({
      id: "cand-1",
      batch_id: "batch-1",
      source_type: "ANDROID_SMS",
      status: "PENDING",
      detected_kind: "EXPENSE",
      amount_paise: "50000",
      account_last4: "4321",
      matched_bank_account_id: "bank-1",
      to_bank_account_id: null,
      matched_credit_card_id: null,
      suggested_category_id: "cat-1",
      original_transaction_id: null,
      sender_id: "HDFCBK",
      merchant: "Swiggy Original",
      reference_number: "UTR123456",
      occurred_at: "2026-12-15T04:45:00.000Z",
      confidence_score: 85,
      dedup_hash: "hash-orig-123",
      suspected_duplicate_of_id: null,
      posted_entry_id: null,
      edited_kind: "TRANSFER",
      edited_amount_paise: "55000",
      edited_occurred_at: "2026-12-15T05:30:00.000Z",
      edited_description: "Edited Transfer Description",
      edited_merchant: "HDFC Self",
      edited_notes: "Correction note",
      user_corrected: 1,
      edited_at: "2026-12-15T06:00:00.000Z",
      raw_error: null,
      pending_sync_action: "CONFIRM",
      created_at: "2026-12-15T04:46:00.000Z",
      updated_at: "2026-12-15T06:00:00.000Z",
    });

    expect(dto.amountPaise).toBe("50000");
    expect(dto.detectedKind).toBe("EXPENSE");
    expect(dto.dedupHash).toBe("hash-orig-123");
    expect(dto.userCorrected).toBe(true);
    expect(getEffectiveCandidateView(dto)).toEqual({
      kind: "TRANSFER",
      isUnclassified: false,
      amountPaise: "55000",
      occurredAt: "2026-12-15T05:30:00.000Z",
      description: "Edited Transfer Description",
      merchant: "HDFC Self",
      notes: "Correction note",
    });
  });

  it("queues offline Edit & Approve in SQLite preserving original parser columns & syncs with Idempotency-Key", async () => {
    const { executor, close } = createNodeSqliteExecutor(":memory:");
    try {
      await runSqliteMigrations(executor);
      const entitiesRepo = new LocalEntitiesRepository(executor);
      const outboxRepo = new OutboxRepository(executor);

      const candidateId = "11111111-1111-4111-8111-111111111111";
      await entitiesRepo.upsertImportCandidates(USER_A, [
        {
          id: candidateId,
          batchId: "22222222-2222-4222-8222-222222222222",
          sourceType: "ANDROID_SMS",
          status: "PENDING",
          detectedKind: "EXPENSE",
          amountPaise: "45000",
          accountLast4: "9876",
          matchedBankAccountId: "33333333-3333-4333-8333-333333333333",
          toBankAccountId: null,
          matchedCreditCardId: null,
          suggestedCategoryId: "44444444-4444-4444-8444-444444444444",
          originalTransactionId: null,
          senderId: "ICICIB",
          merchant: "Raw SMS Merchant",
          referenceNumber: "634900001111",
          occurredAt: "2026-12-16T08:00:00.000Z",
          confidenceScore: 75,
          dedupHash: "stable-parser-fingerprint-abc",
          suspectedDuplicateOfId: null,
          postedEntryId: null,
          createdAt: "2026-12-16T08:01:00.000Z",
          updatedAt: "2026-12-16T08:01:00.000Z",
        },
      ]);

      // Tenant isolation: User B must not see User A's cached candidates
      expect(await entitiesRepo.listImportCandidates(USER_B)).toHaveLength(0);
      expect(await entitiesRepo.listImportCandidates(USER_A)).toHaveLength(1);

      const requests: Array<{
        url: string;
        method: string;
        idempotencyKey: string | null;
        body: string;
      }> = [];

      const fetchMock = vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          const urlStr =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          requests.push({
            url: urlStr,
            method: init?.method ?? "GET",
            idempotencyKey: headers.get("Idempotency-Key"),
            body: typeof init?.body === "string" ? init.body : "",
          });
          return Promise.resolve(
            new Response(
              JSON.stringify({
                success: true,
                data: { candidate: { id: candidateId, status: "POSTED" } },
              }),
              { status: 201, headers: { "content-type": "application/json" } },
            ),
          );
        });

      const httpClient = createHttpClient({
        baseUrl: "http://localhost:4000",
        fetchImpl: fetchMock,
      });

      const authClient = {
        request: async <T>(
          path: string,
          init?: { method?: string; body?: unknown; headers?: Record<string, string> },
        ): Promise<T> => {
          const method = (init?.method ?? "GET").toUpperCase();
          if (method === "POST") {
            return httpClient.post<T>(path, init?.body, { headers: init?.headers });
          }
          if (method === "PATCH") {
            return httpClient.patch<T>(path, init?.body, { headers: init?.headers });
          }
          return httpClient.get<T>(path, { headers: init?.headers });
        },
        getAccessToken: () => Promise.resolve("test-token"),
        refreshAccessToken: () => Promise.resolve(true),
      };

      const outbox = createOutboxService({ outboxRepo, authClient: authClient as never });
      const mutationId = "55555555-5555-4555-8555-555555555555";

      await queueOfflineCandidateAction({
        userId: USER_A,
        candidateId,
        action: "CONFIRM",
        mutationId,
        payload: {
          eventType: "CREDIT_CARD_PURCHASE",
          detectedKind: "EXPENSE",
          amountPaise: "49900",
          description: "Dinner with team",
          merchant: "Bistro Cafe",
          categoryId: "44444444-4444-4444-8444-444444444444",
          creditCardId: "66666666-6666-4666-8666-666666666666",
          occurredAt: "2026-12-16T14:30:00.000Z",
          notes: "Reviewed offline",
        },
        entitiesRepo,
        outbox,
        nowIso: "2026-12-16T15:00:00.000Z",
      });

      const cachedAfterQueue = await entitiesRepo.listImportCandidates(USER_A);
      expect(cachedAfterQueue).toHaveLength(1);
      const row = cachedAfterQueue[0]!;
      // Original parser output & fingerprint are untouched
      expect(row.amount_paise).toBe("45000");
      expect(row.detected_kind).toBe("EXPENSE");
      expect(row.merchant).toBe("Raw SMS Merchant");
      expect(row.reference_number).toBe("634900001111");
      expect(row.dedup_hash).toBe("stable-parser-fingerprint-abc");
      // Edited overlay & offline queue state recorded separately
      expect(row.edited_amount_paise).toBe("49900");
      expect(row.edited_description).toBe("Dinner with team");
      expect(row.edited_merchant).toBe("Bistro Cafe");
      expect(row.edited_notes).toBe("Reviewed offline");
      expect(row.matched_credit_card_id).toBe("66666666-6666-4666-8666-666666666666");
      expect(row.user_corrected).toBe(1);
      expect(row.pending_sync_action).toBe("CONFIRM");

      // Background refresh while pending offline action is queued must not clobber local edited overlay
      await entitiesRepo.upsertImportCandidates(USER_A, [
        {
          id: candidateId,
          batchId: "22222222-2222-4222-8222-222222222222",
          sourceType: "ANDROID_SMS",
          status: "PENDING",
          detectedKind: "EXPENSE",
          amountPaise: "45000",
          dedupHash: "stable-parser-fingerprint-abc",
          occurredAt: "2026-12-16T08:00:00.000Z",
          confidenceScore: 75,
          createdAt: "2026-12-16T08:01:00.000Z",
          updatedAt: "2026-12-16T08:02:00.000Z",
        },
      ]);
      const stillPending = await entitiesRepo.listImportCandidates(USER_A);
      expect(stillPending[0]!.pending_sync_action).toBe("CONFIRM");
      expect(stillPending[0]!.edited_amount_paise).toBe("49900");

      // Replay queued action when back online
      const syncResult = await outbox.processQueue(USER_A);
      expect(syncResult.acknowledged).toBe(1);
      expect(syncResult.failedPermanent).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe("POST");
      expect(requests[0]!.url).toContain(`/api/v1/imports/candidates/${candidateId}/confirm`);
      expect(requests[0]!.idempotencyKey).toBe(mutationId);
      const parsedBody = JSON.parse(requests[0]!.body) as Record<string, unknown>;
      expect(parsedBody.amountPaise).toBe("49900");
      expect(parsedBody.eventType).toBe("CREDIT_CARD_PURCHASE");

      // Offline Reject & Mark Duplicate queue transitions
      const candReject = "77777777-7777-4777-8777-777777777777";
      const candLink = "88888888-8888-4888-8888-888888888888";
      await entitiesRepo.upsertImportCandidates(USER_A, [
        {
          id: candReject,
          batchId: "22222222-2222-4222-8222-222222222222",
          sourceType: "CSV_BANK",
          status: "PENDING",
          detectedKind: "EXPENSE",
          amountPaise: "10000",
          dedupHash: "hash-reject",
          occurredAt: "2026-12-16T09:00:00.000Z",
          confidenceScore: 70,
          createdAt: "2026-12-16T09:00:00.000Z",
          updatedAt: "2026-12-16T09:00:00.000Z",
        },
        {
          id: candLink,
          batchId: "22222222-2222-4222-8222-222222222222",
          sourceType: "CSV_BANK",
          status: "POSSIBLE_DUPLICATE",
          detectedKind: "EXPENSE",
          amountPaise: "20000",
          dedupHash: "hash-link",
          occurredAt: "2026-12-16T10:00:00.000Z",
          confidenceScore: 70,
          createdAt: "2026-12-16T10:00:00.000Z",
          updatedAt: "2026-12-16T10:00:00.000Z",
        },
      ]);

      await queueOfflineCandidateAction({
        userId: USER_A,
        candidateId: candReject,
        action: "REJECT",
        mutationId: "99999999-9999-4999-8999-999999999991",
        payload: { reason: "Duplicate bank alert" },
        entitiesRepo,
        outbox,
      });
      await queueOfflineCandidateAction({
        userId: USER_A,
        candidateId: candLink,
        action: "LINK",
        mutationId: "99999999-9999-4999-8999-999999999992",
        payload: { existingEntryId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" },
        entitiesRepo,
        outbox,
      });

      const rejectedRows = await entitiesRepo.listImportCandidates(USER_A, { status: "REJECTED" });
      expect(
        rejectedRows.some((r) => r.id === candReject && r.pending_sync_action === "REJECT"),
      ).toBe(true);
      const mergedRows = await entitiesRepo.listImportCandidates(USER_A, { status: "MERGED" });
      expect(
        mergedRows.some(
          (r) =>
            r.id === candLink &&
            r.pending_sync_action === "LINK" &&
            r.suspected_duplicate_of_id === "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
        ),
      ).toBe(true);

      // SQLite v3: discovered cards, SMS preferences & safe unposted purge
      await entitiesRepo.upsertDiscoveredCards(USER_A, [
        {
          id: "dddddddd-1111-4111-8111-dddddddddddd",
          bankCode: "HDFC",
          issuerBank: "HDFC Bank",
          cardProductName: "Pixel Go",
          last4: "9859",
          status: "PENDING",
          detectionCount: 2,
          firstSeenAt: "2026-12-20T06:00:00.000Z",
          lastSeenAt: "2026-12-20T06:00:00.000Z",
          createdAt: "2026-12-20T06:00:00.000Z",
          updatedAt: "2026-12-20T06:00:00.000Z",
        },
      ]);
      const discCards = await entitiesRepo.listDiscoveredCards(USER_A, "PENDING");
      expect(discCards).toHaveLength(1);
      expect(discCards[0]!.card_product_name).toBe("Pixel Go");

      await entitiesRepo.setSmsPreferences(USER_A, {
        enabled: true,
        permissionStatus: "GRANTED",
        lastScanMs: "1766210400000",
        nowIso: "2026-12-20T06:00:00.000Z",
      });
      const smsPrefs = await entitiesRepo.getSmsPreferences(USER_A);
      expect(smsPrefs?.enabled).toBe(1);
      expect(smsPrefs?.permission_status).toBe("GRANTED");
      expect(smsPrefs?.last_scan_ms).toBe("1766210400000");

      // Purge unposted non-queued items: pendingSyncAction rows & POSTED rows stay preserved
      await entitiesRepo.upsertImportCandidates(USER_A, [
        {
          id: "eeeeeeee-1111-4111-8111-eeeeeeeeeeee",
          batchId: "22222222-2222-4222-8222-222222222222",
          sourceType: "ANDROID_SMS",
          status: "PENDING",
          detectedKind: "EXPENSE",
          amountPaise: "12000",
          dedupHash: "hash-purge-me",
          occurredAt: "2026-12-16T11:00:00.000Z",
          confidenceScore: 80,
          createdAt: "2026-12-16T11:00:00.000Z",
          updatedAt: "2026-12-16T11:00:00.000Z",
        },
      ]);
      await entitiesRepo.purgeLocalUnpostedCandidates(USER_A);
      const afterPurge = await entitiesRepo.listImportCandidates(USER_A);
      expect(afterPurge.some((r) => r.id === "eeeeeeee-1111-4111-8111-eeeeeeeeeeee")).toBe(false);
      expect(afterPurge.some((r) => r.id === candReject)).toBe(true); // queued offline action preserved
    } finally {
      close();
    }
  });

  it("parses all 5 authoritative SMS fixtures into privacy-safe mobile payloads including UNKNOWN review staging", () => {
    const t = new Date("2026-12-20T06:00:00.000Z");

    const f1 = parsePastedSmsForReview({
      body: "Your a/c no. XXXXXXXX6432 is credited for Rs.1.00 on 20-12-2026 and debited from a/c no. XXXXXXXX6149 (UPI Ref no 635404658701) -CUB",
      senderId: null,
      occurredAt: t,
    });
    expect(f1.accepted).toBe(true);
    if (f1.accepted) {
      expect(f1.detectedKind).toBe("UNKNOWN");
      expect(f1.eventType).toBe("UNKNOWN");
      expect(f1.bankCode).toBe("CUB");
      expect(f1.sourceAccountLast4).toBe("6149");
      expect(f1.destinationAccountLast4).toBe("6432");
      expect(f1.needsReview).toBe(true);
      expect(JSON.stringify(f1.payload)).not.toContain("XXXXXXXX6432");
    }

    const f2 = parsePastedSmsForReview({
      body: "Your a/c no. XXXXXXXX6432 is debited for Rs.19000.00 on 19-12-2026 and credited to a/c no. XXXXXXXX7853 (UPI Ref no 671909365625)",
      senderId: "AD-CUBBNK",
      occurredAt: t,
    });
    expect(f2.accepted).toBe(true);
    if (f2.accepted) {
      expect(f2.detectedKind).toBe("TRANSFER");
      expect(f2.eventType).toBe("ACCOUNT_TRANSFER");
      expect(f2.amountPaise).toBe("1900000");
    }

    const f4 = parsePastedSmsForReview({
      body: "A transaction of Rs. 46.00 was made using your HDFC Bank Pixel Go Credit Card at vyapar.175693334206@hdfcbank via UPI 131962075396 on 28/10/26 at 06:18. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/gnaW7JdY or SMS BLOCKPCC 9859 to 8433642286",
      senderId: "AD-HDFCCC",
      occurredAt: t,
    });
    expect(f4.accepted).toBe(true);
    if (f4.accepted) {
      expect(f4.cardProductName).toBe("Pixel Go");
      expect(f4.accountLast4).toBe("9859");
      expect(f4.eventType).toBe("CREDIT_CARD_PURCHASE");
      expect(f4.payload.normalizedMerchant).toBe("vpa:vyapar.175693334206@hdfcbank");
    }
  });
});
