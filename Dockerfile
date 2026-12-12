FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY openapi.yaml ./

ENV PORT=8080
ENV RELAY_DB_PATH=/data/relay.db

RUN mkdir -p /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "src/server.js"]
