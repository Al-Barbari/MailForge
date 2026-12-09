FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile || pnpm install

COPY apps/web apps/web
RUN pnpm --filter @mailforge/web build

EXPOSE 3000
CMD ["pnpm", "--filter", "@mailforge/web", "start"]
