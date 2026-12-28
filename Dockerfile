FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

ARG VITE_LLM_API_BASE_URL=""
ARG VITE_POSTGREST_URL=""
ARG VITE_OBJECT_STORAGE_PUBLIC_URL=""
ARG VITE_SANDBOX_GATEWAY_URL=""

ENV VITE_LLM_API_BASE_URL=$VITE_LLM_API_BASE_URL
ENV VITE_POSTGREST_URL=$VITE_POSTGREST_URL
ENV VITE_OBJECT_STORAGE_PUBLIC_URL=$VITE_OBJECT_STORAGE_PUBLIC_URL
ENV VITE_SANDBOX_GATEWAY_URL=$VITE_SANDBOX_GATEWAY_URL

COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
COPY server.ts ./

RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY server.ts ./server.ts
COPY src/utils/pqcAuth.ts ./src/utils/pqcAuth.ts

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
