FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY user-service/package.json user-service/package.json
RUN npm ci --omit=dev --workspace user-service --workspace @crm/shared
FROM node:22-bookworm-slim
ENV NODE_ENV=production SERVICE_NAME=user-service PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY shared ./shared
COPY user-service ./user-service
# Place the official RDS CA bundle in certs before building for Aurora.
COPY certs ./certs
RUN test -s /app/certs/global-bundle.pem
USER node
EXPOSE 3000
CMD ["node","user-service/src/server.js"]
