FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY transaction-service/package.json transaction-service/package.json
# The lockfile also lists the ingestion Lambda workspace, so its manifest must be present for npm ci.
COPY transaction-service/lambdas/ingestion/package.json transaction-service/lambdas/ingestion/package.json
RUN npm ci --omit=dev --workspace transaction-service --workspace @crm/shared
FROM node:22-bookworm-slim
ENV NODE_ENV=production SERVICE_NAME=transaction-service PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY shared ./shared
COPY transaction-service/package.json ./transaction-service/package.json
COPY transaction-service/src ./transaction-service/src
# Place the official RDS CA bundle in certs before building for Aurora.
COPY certs ./certs
USER node
EXPOSE 3000
CMD ["node","transaction-service/src/server.js"]
