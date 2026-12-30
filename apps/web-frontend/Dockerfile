# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f apps/web-frontend/Dockerfile .
FROM node:24-alpine AS base
RUN npm i -g pnpm@10.12.4 turbo@2.11.10 # turbo as in pnpm-lock.yaml
WORKDIR /app

FROM base AS pruner
COPY . .
RUN turbo prune web-frontend --docker

FROM base AS builder
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WS_URL
# Book covers: next/image only optimises URLs under this base (next.config.ts remotePatterns, fixed at build time).
ARG NEXT_PUBLIC_MEDIA_BASE_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} NEXT_PUBLIC_WS_URL=${NEXT_PUBLIC_WS_URL} NEXT_PUBLIC_MEDIA_BASE_URL=${NEXT_PUBLIC_MEDIA_BASE_URL}
# U4 footer contact details (optional; inlined at build time)
ARG NEXT_PUBLIC_CONTACT_PHONE NEXT_PUBLIC_CONTACT_WHATSAPP NEXT_PUBLIC_CONTACT_EMAIL
ENV NEXT_PUBLIC_CONTACT_PHONE=${NEXT_PUBLIC_CONTACT_PHONE} NEXT_PUBLIC_CONTACT_WHATSAPP=${NEXT_PUBLIC_CONTACT_WHATSAPP} NEXT_PUBLIC_CONTACT_EMAIL=${NEXT_PUBLIC_CONTACT_EMAIL}
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN turbo run build --filter=web-frontend

FROM node:24-alpine AS runner
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=builder --chown=node:node /app/apps/web-frontend/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web-frontend/.next/static ./apps/web-frontend/.next/static
COPY --from=builder --chown=node:node /app/apps/web-frontend/public ./apps/web-frontend/public
USER node
EXPOSE 3000
CMD ["node", "apps/web-frontend/server.js"]
