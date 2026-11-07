FROM node:24-bookworm

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .

RUN npx playwright install --with-deps chromium \
    && npm run build \
    && npm prune --omit=dev --no-audit --no-fund

ENV NODE_ENV=production

EXPOSE 3100

CMD ["node", "dist/main.js"]
