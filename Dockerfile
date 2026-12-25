# syntax=docker/dockerfile:1

# node:22-bookworm-slim (multi-arch index; Dependabot bumps the digest).
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /src
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json packages/domain/package.json
RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY backend backend
COPY packages packages
COPY scripts/build-servers.mjs scripts/build-servers.mjs
RUN node scripts/build-servers.mjs

# Distroless: no shell, no package manager, runs as uid 65532.
# gcr.io/distroless/nodejs22-debian13:nonroot (multi-arch index; Dependabot bumps the digest).
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/dist/servers/ /app/
EXPOSE 8080
# The image entrypoint is node; the workload is chosen by overriding this argument.
CMD ["/app/api/index.js"]
