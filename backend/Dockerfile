# One image runs BOTH the API and the worker (compose sets a different "command").
# They share code on purpose: the design needs ONE payment-result function used by both.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .
EXPOSE 4000
CMD ["node", "src/server.js"]