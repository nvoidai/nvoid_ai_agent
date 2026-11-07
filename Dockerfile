FROM node:22-bookworm
WORKDIR /app
COPY package*.json ./
RUN npm install --ignore-scripts && npx playwright install --with-deps chromium
COPY . .
RUN npm run build
ENV NODE_ENV=production HEADLESS=true
CMD ["node", "dist/server.js"]
