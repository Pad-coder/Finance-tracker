import type {
  CategoryKind,
  DiscoveredCardCandidate,
  DiscoveredCardStatus,
  ImportBatch,
  ImportCandidate,
  ImportCandidateStatus,
  ImportSourceType,
  MerchantCategoryRule,
  Prisma,
  PrismaClient,
} from "@prisma/client";

const FUZZY_WINDOW_MS = 48 * 60 * 60 * 1000; // ±48 hours

export class ImportsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lockCandidateForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    candidateId: string,
  ): Promise<ImportCandidate | null> {
    const rows = await tx.$queryRaw<ImportCandidate[]>`
      SELECT *
      FROM "ImportCandidate"
      WHERE "userId" = ${userId}::uuid
        AND id = ${candidateId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async lockDiscoveredCardForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    discoveredCardId: string,
  ): Promise<DiscoveredCardCandidate | null> {
    const rows = await tx.$queryRaw<DiscoveredCardCandidate[]>`
      SELECT *
      FROM "DiscoveredCardCandidate"
      WHERE "userId" = ${userId}::uuid
        AND id = ${discoveredCardId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async findExactReferenceMatch(
    tx: Prisma.TransactionClient,
    userId: string,
    referenceNumber: string,
  ): Promise<{ entryId: string | null; candidateId: string | null }> {
    const [entry, candidate] = await Promise.all([
      tx.journalEntry.findFirst({
        where: {
          userId,
          referenceNumber: { equals: referenceNumber, mode: "insensitive" },
          kind: { not: "REVERSAL" },
          reversedBy: null,
        },
        select: { id: true },
      }),
      tx.importCandidate.findFirst({
        where: {
          userId,
          referenceNumber: { equals: referenceNumber, mode: "insensitive" },
          status: { notIn: ["REJECTED", "DUPLICATE_EXACT"] },
        },
        select: { id: true },
      }),
    ]);

    return {
      entryId: entry?.id ?? null,
      candidateId: candidate?.id ?? null,
    };
  }

  async findCandidateByDedupHash(
    tx: Prisma.TransactionClient,
    userId: string,
    dedupHash: string,
  ): Promise<Pick<ImportCandidate, "id" | "status"> | null> {
    return tx.importCandidate.findFirst({
      where: { userId, dedupHash },
      select: { id: true, status: true },
    });
  }

  /**
   * Conservative Layer-3 heuristic match: same user, same exact amountPaise,
   * occurredAt within ±48h, and optional matching account/card ledger account.
   * Never auto-merges; only flags POSSIBLE_DUPLICATE for explicit user review.
   */
  async findFuzzyDuplicateEntry(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      amountPaise: bigint;
      occurredAt: Date;
      ledgerAccountId?: string | null;
    },
  ): Promise<string | null> {
    const windowStart = new Date(params.occurredAt.getTime() - FUZZY_WINDOW_MS);
    const windowEnd = new Date(params.occurredAt.getTime() + FUZZY_WINDOW_MS);

    const rows = params.ledgerAccountId
      ? await tx.$queryRaw<Array<{ id: string }>>`
          SELECT je.id
          FROM "JournalEntry" je
          INNER JOIN "JournalLine" jl
            ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
          LEFT JOIN "JournalEntry" rev
            ON rev."reversesEntryId" = je.id AND rev."userId" = je."userId"
          WHERE je."userId" = ${params.userId}::uuid
            AND je.kind <> 'REVERSAL'
            AND rev.id IS NULL
            AND je."occurredAt" >= ${windowStart}
            AND je."occurredAt" <= ${windowEnd}
            AND jl."amountPaise" = ${params.amountPaise}
            AND jl."ledgerAccountId" = ${params.ledgerAccountId}::uuid
          ORDER BY je."occurredAt" DESC
          LIMIT 1
        `
      : await tx.$queryRaw<Array<{ id: string }>>`
          SELECT je.id
          FROM "JournalEntry" je
          INNER JOIN "JournalLine" jl
            ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
          LEFT JOIN "JournalEntry" rev
            ON rev."reversesEntryId" = je.id AND rev."userId" = je."userId"
          WHERE je."userId" = ${params.userId}::uuid
            AND je.kind <> 'REVERSAL'
            AND rev.id IS NULL
            AND je."occurredAt" >= ${windowStart}
            AND je."occurredAt" <= ${windowEnd}
            AND jl."amountPaise" = ${params.amountPaise}
          ORDER BY je."occurredAt" DESC
          LIMIT 1
        `;

    return rows[0]?.id ?? null;
  }

  async findActiveCategoryRule(
    tx: Prisma.TransactionClient,
    userId: string,
    normalizedMerchant: string,
    categoryKind: CategoryKind,
  ): Promise<(MerchantCategoryRule & { category: { id: string; isArchived: boolean } }) | null> {
    return tx.merchantCategoryRule.findFirst({
      where: {
        userId,
        normalizedMerchant,
        categoryKind,
        isActive: true,
      },
      include: {
        category: { select: { id: true, isArchived: true } },
      },
    });
  }

  async listBatches(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ImportBatch[]; total: number }> {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.importBatch.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.importBatch.count({ where: { userId } }),
    ]);
    return { items, total };
  }

  async findBatchById(
    userId: string,
    batchId: string,
  ): Promise<(ImportBatch & { candidates: ImportCandidate[] }) | null> {
    return this.prisma.importBatch.findFirst({
      where: { id: batchId, userId },
      include: {
        candidates: {
          orderBy: { occurredAt: "desc" },
          take: 200,
        },
      },
    });
  }

  async listCandidates(
    userId: string,
    filters: {
      batchId?: string;
      status?: ImportCandidateStatus;
      sourceType?: ImportSourceType;
      page: number;
      limit: number;
    },
  ): Promise<{ items: ImportCandidate[]; total: number }> {
    const where: Prisma.ImportCandidateWhereInput = {
      userId,
      ...(filters.batchId ? { batchId: filters.batchId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.sourceType ? { sourceType: filters.sourceType } : {}),
    };
    const skip = (filters.page - 1) * filters.limit;
    const [items, total] = await Promise.all([
      this.prisma.importCandidate.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        skip,
        take: filters.limit,
      }),
      this.prisma.importCandidate.count({ where }),
    ]);
    return { items, total };
  }

  async listDiscoveredCards(
    userId: string,
    filters: { status?: DiscoveredCardStatus; page: number; limit: number },
  ): Promise<{ items: DiscoveredCardCandidate[]; total: number }> {
    const where: Prisma.DiscoveredCardCandidateWhereInput = {
      userId,
      ...(filters.status ? { status: filters.status } : {}),
    };
    const skip = (filters.page - 1) * filters.limit;
    const [items, total] = await Promise.all([
      this.prisma.discoveredCardCandidate.findMany({
        where,
        orderBy: [{ lastSeenAt: "desc" }, { createdAt: "desc" }],
        skip,
        take: filters.limit,
      }),
      this.prisma.discoveredCardCandidate.count({ where }),
    ]);
    return { items, total };
  }

  async listCategoryRules(
    userId: string,
    filters: { search?: string; categoryKind?: "INCOME" | "EXPENSE"; page: number; limit: number },
  ): Promise<{ items: MerchantCategoryRule[]; total: number }> {
    const where: Prisma.MerchantCategoryRuleWhereInput = {
      userId,
      isActive: true,
      ...(filters.categoryKind ? { categoryKind: filters.categoryKind } : {}),
      ...(filters.search
        ? {
            OR: [
              { normalizedMerchant: { contains: filters.search, mode: "insensitive" } },
              { originalMerchantExample: { contains: filters.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const skip = (filters.page - 1) * filters.limit;
    const [items, total] = await Promise.all([
      this.prisma.merchantCategoryRule.findMany({
        where,
        orderBy: [{ matchCount: "desc" }, { updatedAt: "desc" }],
        skip,
        take: filters.limit,
      }),
      this.prisma.merchantCategoryRule.count({ where }),
    ]);
    return { items, total };
  }

  async findCandidateById(userId: string, candidateId: string): Promise<ImportCandidate | null> {
    return this.prisma.importCandidate.findFirst({
      where: { id: candidateId, userId },
    });
  }
}
