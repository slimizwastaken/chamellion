FROM node:26-alpine

WORKDIR /app

# Zero runtime dependencies: only the source, client, fixtures and tools.
COPY package.json ./
COPY src ./src
COPY client ./client
COPY fixtures ./fixtures
COPY tools ./tools

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATABASE_PATH=/data/chamelion.db \
    MODEL_MODE=mock

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8080

CMD ["node", "src/server.js"]
