FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/api/package.json apps/api/tsconfig.json apps/api/prisma.config.ts ./apps/api/
COPY apps/api/prisma ./apps/api/prisma

RUN pnpm install --frozen-lockfile --filter @rupee-ledger/shared --filter @rupee-ledger/api

COPY packages/shared/src ./packages/shared/src
COPY apps/api/src ./apps/api/src

# Dummy URL allows Prisma Client generation without connecting to a live database during image build
RUN DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/rupee_ledger" \
    pnpm --filter @rupee-ledger/api exec prisma generate && \
    pnpm --filter @rupee-ledger/shared build && \
    pnpm --filter @rupee-ledger/api build

EXPOSE 4000

CMD ["sh", "-c", "pnpm --filter @rupee-ledger/api exec prisma migrate deploy && node apps/api/dist/server.js"]
