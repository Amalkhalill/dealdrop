FROM node:22-slim
WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .
EXPOSE 5173
# The Vite dev server: serves the React app and proxies /api to the API container.
CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]
