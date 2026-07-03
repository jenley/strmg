# 阶段 1: 安装依赖
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache python3 make g++ && npm ci --production

# 阶段 2: 运行 (仅复制必要文件)
FROM node:24-alpine
RUN apk add --no-cache tini
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY server.js ./
COPY server ./server
COPY public ./public
COPY package.json ./

ENV NODE_ENV=production
ENV PORT=4200
ENV DATABASE_PATH=/app/data/database.sqlite
EXPOSE 4200

HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:4200/api/health || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]
