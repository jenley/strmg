FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache python3 make g++ && npm ci --production
COPY server.js ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production
ENV PORT=4200
ENV DATABASE_PATH=/app/data/database.sqlite
EXPOSE 4200
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:4200/api/health || exit 1
CMD ["node", "server.js"]
