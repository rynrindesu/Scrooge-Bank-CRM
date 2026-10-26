# Build from the repo root (the image needs /shared):
#   docker build -f scoring-service/Dockerfile -t scoring-service .
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY scoring-service/package.json scoring-service/package.json
RUN npm ci --omit=dev --workspace scoring-service --workspace @crm/shared

FROM node:22-bookworm-slim
ENV NODE_ENV=production SERVICE_NAME=scoring-service PORT=3000
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY shared ./shared
# Only the API: the crm-scoring Lambda (scoring-service/lambdas) ships separately.
COPY scoring-service/package.json scoring-service/package.json
COPY scoring-service/src scoring-service/src
# RDS CA bundle for DB_SSL_CA when connecting to Aurora. Download it into certs/
# first (see certs/README.md); the build stops here if it is missing.
COPY certs ./certs
RUN test -s /app/certs/global-bundle.pem
USER node
EXPOSE 3000
CMD ["node", "scoring-service/src/server.js"]
