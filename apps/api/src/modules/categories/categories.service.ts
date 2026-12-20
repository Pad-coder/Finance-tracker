import type { Category, Prisma, PrismaClient } from "@prisma/client";
import { ConflictError, ForbiddenError, NotFoundError } from "../../common/errors/app-error.js";
import type { LedgerService } from "../ledger/ledger.service.js";
import type {
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from "./categories.schema.js";

export interface SerializedCategory {
  id: string;
  ledgerAccountId: string;
  name: string;
  kind: string;
  icon: string | null;
  colorHex: string | null;
  isSystem: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

function serializeCategory(cat: Category): SerializedCategory {
  return {
    id: cat.id,
    ledgerAccountId: cat.ledgerAccountId,
    name: cat.name,
    kind: cat.kind,
    icon: cat.icon,
    colorHex: cat.colorHex,
    isSystem: cat.isSystem,
    isArchived: cat.isArchived,
    createdAt: cat.createdAt.toISOString(),
    updatedAt: cat.updatedAt.toISOString(),
  };
}

export class CategoriesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly ledgerService?: LedgerService,
  ) {}

  async listCategories(userId: string, query: ListCategoriesQuery) {
    const where = {
      userId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.includeArchived ? {} : { isArchived: false }),
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.category.findMany({
        where,
        orderBy: [{ isSystem: "desc" }, { name: "asc" }],
        skip,
        take: query.limit,
      }),
      this.prisma.category.count({ where }),
    ]);

    return {
      items: items.map(serializeCategory),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  async getCategoryById(userId: string, categoryId: string): Promise<SerializedCategory> {
    const category = await this.prisma.category.findFirst({
      where: { id: categoryId, userId },
    });
    if (!category) {
      throw new NotFoundError("Category not found.");
    }
    return serializeCategory(category);
  }

  async createCategory(
    userId: string,
    input: CreateCategoryInput,
    idempotencyKey?: string,
  ): Promise<{ category: SerializedCategory; replayed: boolean }> {
    const runInTx = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.category.findFirst({
        where: {
          userId,
          kind: input.kind,
          name: { equals: input.name, mode: "insensitive" },
        },
      });
      if (existing) {
        throw new ConflictError(
          "CATEGORY_ALREADY_EXISTS",
          `A ${input.kind.toLowerCase()} category named "${input.name}" already exists.`,
        );
      }

      const ledgerAccount = await tx.ledgerAccount.create({
        data: {
          userId,
          name: `${input.kind === "INCOME" ? "Income" : "Expense"}: ${input.name}`,
          type: input.kind,
          isSystem: false,
        },
      });

      const created = await tx.category.create({
        data: {
          userId,
          ledgerAccountId: ledgerAccount.id,
          name: input.name,
          kind: input.kind,
          icon: input.icon ?? null,
          colorHex: input.colorHex ?? null,
          isSystem: false,
        },
      });

      return serializeCategory(created);
    };

    if (idempotencyKey && this.ledgerService) {
      const res = await this.ledgerService.runIdempotent({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/categories",
        requestBody: input,
        execute: async (tx) => {
          const category = await runInTx(tx);
          return { statusCode: 201, payload: category };
        },
      });
      return { category: res.payload, replayed: res.replayed };
    }

    const category = await this.prisma.$transaction(runInTx);
    return { category, replayed: false };
  }

  async updateCategory(
    userId: string,
    categoryId: string,
    input: UpdateCategoryInput,
  ): Promise<SerializedCategory> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.category.findFirst({
        where: { id: categoryId, userId },
      });
      if (!existing) {
        throw new NotFoundError("Category not found.");
      }

      if (existing.isSystem && input.isArchived === true) {
        throw new ForbiddenError(
          "SYSTEM_CATEGORY_PROTECTED",
          "Default system categories cannot be archived or deleted.",
        );
      }

      if (input.name && input.name.toLowerCase() !== existing.name.toLowerCase()) {
        const duplicate = await tx.category.findFirst({
          where: {
            userId,
            kind: existing.kind,
            name: { equals: input.name, mode: "insensitive" },
            id: { not: existing.id },
          },
        });
        if (duplicate) {
          throw new ConflictError(
            "CATEGORY_ALREADY_EXISTS",
            `Another ${existing.kind.toLowerCase()} category named "${input.name}" already exists.`,
          );
        }

        await tx.ledgerAccount.update({
          where: { id: existing.ledgerAccountId },
          data: {
            name: `${existing.kind === "INCOME" ? "Income" : "Expense"}: ${input.name}`,
          },
        });
      }

      if (input.isArchived !== undefined) {
        await tx.ledgerAccount.update({
          where: { id: existing.ledgerAccountId },
          data: { isArchived: input.isArchived },
        });
      }

      return tx.category.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.colorHex !== undefined ? { colorHex: input.colorHex } : {}),
          ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
        },
      });
    });

    return serializeCategory(updated);
  }

  async archiveCategory(userId: string, categoryId: string): Promise<SerializedCategory> {
    const archived = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.category.findFirst({
        where: { id: categoryId, userId },
      });
      if (!existing) {
        throw new NotFoundError("Category not found.");
      }
      if (existing.isSystem) {
        throw new ForbiddenError(
          "SYSTEM_CATEGORY_PROTECTED",
          "Default system categories cannot be deleted.",
        );
      }
      if (existing.isArchived) {
        throw new ConflictError("ALREADY_ARCHIVED", "Category is already archived.");
      }

      await tx.ledgerAccount.update({
        where: { id: existing.ledgerAccountId },
        data: { isArchived: true },
      });

      return tx.category.update({
        where: { id: existing.id },
        data: { isArchived: true },
      });
    });

    return serializeCategory(archived);
  }
}
