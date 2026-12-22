FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/bridge-pretix/package.json ./packages/bridge-pretix/
COPY packages/react/package.json ./packages/react/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace=@ihatestubhub/core --workspace=@ihatestubhub/api --no-audit
COPY packages/core ./packages/core
COPY apps/api ./apps/api
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/api
RUN npm prune --omit=dev --workspace=@ihatestubhub/core --workspace=@ihatestubhub/api --no-audit

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/core/package.json ./packages/core/
COPY --from=build /app/packages/core/dist ./packages/core/dist
COPY --from=build /app/apps/api/package.json ./apps/api/
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY scripts/check-readiness.mjs ./scripts/check-readiness.mjs
# A private checkout can supply owner-only manifests. The runtime runs as
# node and needs these public files to resolve workspace imports.
RUN chmod 0444 packages/core/package.json apps/api/package.json scripts/check-readiness.mjs
ENV PORT=4000 NODE_ENV=production
USER node
RUN node --input-type=module -e 'import "@ihatestubhub/core"; import "./apps/api/dist/app.js"'
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
