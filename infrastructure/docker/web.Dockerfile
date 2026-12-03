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
COPY apps/web/ ./apps/web/
RUN npm run build:packages && npm --workspace=@tradepulse/web run build

FROM nginx:1.27-alpine
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY infrastructure/nginx/default.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
