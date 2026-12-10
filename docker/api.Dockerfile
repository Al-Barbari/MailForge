FROM node:22-alpine AS base
RUN apk add --no-cache openssl && corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY .npmrc pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/

RUN pnpm install --frozen-lockfile

COPY packages/database packages/database
COPY packages/shared packages/shared
COPY apps/api apps/api

RUN pnpm --filter @mailforge/database db:generate
RUN pnpm --filter @mailforge/shared build
RUN pnpm --filter @mailforge/database build
RUN pnpm --filter @mailforge/api build

EXPOSE 4000
CMD ["node", "apps/api/dist/server.js"]
