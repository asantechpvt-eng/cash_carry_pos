# AsanTech POS app — multi-stage Next.js standalone build.
# Build context is the REPO ROOT (see docker-compose*.yml) so the npm
# workspaces (apps/*, packages/*) resolve exactly like a local install.
FROM node:20-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/app/package.json apps/app/package.json
COPY apps/realtime/package.json apps/realtime/package.json
COPY packages/billing/package.json packages/billing/package.json
COPY packages/db/package.json packages/db/package.json
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund

FROM node:20-alpine AS builder
WORKDIR /repo
COPY --from=deps /repo/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Single-tenant instance (demo-pos, same pattern as kkr-pos): the realtime
# host is baked into the client bundle at build time (NEXT_PUBLIC_* vars
# are inlined by Next.js), so a runtime-only env var would never reach
# browsers. The per-tenant compose file passes NEXT_PUBLIC_REALTIME_URL
# as a build arg.
ARG NEXT_PUBLIC_REALTIME_URL
ENV NEXT_PUBLIC_REALTIME_URL=$NEXT_PUBLIC_REALTIME_URL
# Demo Cash & Carry (owner Dec 21, 2026): NEXT_PUBLIC_DEMO_MODE=1
# bakes demo branding/safeguards into the client bundle
# (lib/demo-mode.ts). Unset = normal build, unchanged.
ARG NEXT_PUBLIC_DEMO_MODE
ENV NEXT_PUBLIC_DEMO_MODE=$NEXT_PUBLIC_DEMO_MODE
RUN npm run build --workspace=@asantech/app

FROM node:20-alpine AS runner
WORKDIR /repo
ENV NODE_ENV=production
ENV PORT=3000
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=builder --chown=nextjs:nodejs /repo/apps/app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /repo/apps/app/.next/static ./apps/app/.next/static
COPY --from=builder --chown=nextjs:nodejs /repo/apps/app/public ./apps/app/public
# Uploaded menu photos (MEDIA_DIR): the directory must exist and be
# writable by the runtime user; in compose it is a named volume whose
# first-use initialization inherits this ownership.
RUN mkdir -p /repo/uploads && chown nextjs:nodejs /repo/uploads
USER nextjs
EXPOSE 3000
CMD ["node", "apps/app/server.js"]
