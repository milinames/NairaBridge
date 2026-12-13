FROM node:20-bookworm-slim

ENV NODE_ENV=production

WORKDIR /app

RUN apt-get update \
  && apt-get install --no-install-recommends -y sqlite3 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.mjs storage.mjs ./
COPY public ./public

RUN mkdir -p /app/data \
  && chown -R node:node /app

USER node

EXPOSE 4173

CMD ["node", "server.mjs"]
