# Static frontend (real mode) + Caddy. Build context: ./frontend (see docker-compose.yml)
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Real mode: no VITE_DATA_MODE, no VITE_USE_MOCK. Never put a secret in a VITE_ variable.
RUN npm run build

FROM caddy:2
COPY --from=build /app/dist /srv/www
