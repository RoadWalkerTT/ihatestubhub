FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/bridge-pretix/package.json ./packages/bridge-pretix/
COPY packages/react/package.json ./packages/react/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace=@ihatestubhub/core --workspace=@ihatestubhub/web --no-audit
COPY packages/core ./packages/core
COPY apps/web ./apps/web
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT_STANDALONE=1
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/web

FROM node:22-alpine
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public/tickets.js /app/apps/web/public/tickets.d.ts ./apps/web/public/
COPY --from=build --chown=node:node /app/apps/web/public/templates ./apps/web/public/templates
ENV PORT=3000 NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
USER node
RUN mkdir -p /app/apps/web/public/branding
EXPOSE 3000
CMD ["sh", "-c", "HOSTNAME=0.0.0.0 exec node apps/web/server.js"]
