# Social Engine («Живой мир Lite»): самостоятельный MCP-сервер. Внешних зависимостей нет.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY constitution ./constitution
COPY scenarios ./scenarios
ENV NODE_ENV=production SOCIAL_ENGINE_DB=/data/social-engine.db
RUN addgroup -S se && adduser -S se -G se && mkdir -p /data && chown se:se /data
USER se
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "bin/social-engine.js", "serve", "--host", "0.0.0.0", "--port", "8787"]
