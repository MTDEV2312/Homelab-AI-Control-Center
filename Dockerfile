FROM node:24-alpine AS base
WORKDIR /app
RUN npm install -g pnpm@12.16.1

FROM base AS api
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY src ./src
RUN mkdir -p /data && chown -R node:node /data /app
USER node
ENV NODE_ENV=production \
    PORT=3001 \
    SQLITE_DB_PATH=/data/control-center.db
EXPOSE 3001
CMD ["node", "--experimental-strip-types", "src/server.ts"]

FROM base AS web-builder
COPY package.json pnpm-lock.yaml index.html tsconfig.json vite.config.ts env.d.ts ./
COPY src ./src
RUN pnpm install --frozen-lockfile --config.strict-dep-builds=false && pnpm build

FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-builder /app/dist /usr/share/nginx/html
EXPOSE 80
