FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev
COPY . .
RUN npm run build && npm run build:server

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
# the database schema and Supabase's certificate authority
COPY server/migrations ./server/migrations
COPY server/supabase-ca.crt ./server/
USER node
EXPOSE 3000
CMD ["node", "dist-server/index.mjs"]
