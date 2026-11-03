# Build from the repo root (the image needs /shared):
#   docker build -f client-service/Dockerfile -t client-service .
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY client-service/package.json client-service/package.json
RUN npm ci --omit=dev --workspace client-service --workspace @crm/shared

FROM node:22-bookworm-slim
ENV NODE_ENV=production SERVICE_NAME=client-service PORT=3000
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY shared ./shared
COPY client-service/package.json client-service/package.json
COPY client-service/src client-service/src
# RDS CA bundle for DB_SSL_CA when connecting to Aurora. Download it into certs/
# first (see certs/README.md); the build stops here if it is missing.
COPY certs ./certs
RUN test -s /app/certs/global-bundle.pem
USER node
EXPOSE 3000
CMD ["node", "client-service/src/server.js"]
