# Багатоетапна збірка: залежності встановлюються окремо, у фінальний образ потрапляє лише потрібне.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/mailer.db \
    LOG_FILE=/app/logs/app.log \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY pages ./pages

# Запуск від непривілейованого користувача; база й логи — в окремих томах
RUN mkdir -p /app/data /app/logs && chown -R node:node /app/data /app/logs
USER node
VOLUME ["/app/data", "/app/logs"]
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]