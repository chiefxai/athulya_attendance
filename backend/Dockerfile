FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    API_BIND_HOST=0.0.0.0

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

COPY --chown=node:node . .
USER node

EXPOSE 3000
CMD ["node", "src/server.js"]
