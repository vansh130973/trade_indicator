FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY database/package.json ./database/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/validation/package.json ./packages/validation/package.json
COPY packages/market-data/package.json ./packages/market-data/package.json
COPY packages/indicators/package.json ./packages/indicators/package.json
COPY packages/risk-engine/package.json ./packages/risk-engine/package.json
COPY packages/notifications/package.json ./packages/notifications/package.json
COPY packages/strategy-engine/package.json ./packages/strategy-engine/package.json
COPY packages/broker-adapters/package.json ./packages/broker-adapters/package.json
RUN npm ci
COPY packages/ ./packages/
COPY database/ ./database/
COPY apps/worker/ ./apps/worker/
RUN DATABASE_URL="mysql://localhost:3306/tradepulse_x" npm run db:generate && npm run build:packages && npm --workspace=@tradepulse/worker run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/worker/dist ./apps/worker/dist
COPY --from=builder /app/apps/worker/package.json ./apps/worker/package.json
CMD ["node", "apps/worker/dist/index.js"]
