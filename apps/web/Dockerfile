FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/bridge-pretix/package.json ./packages/bridge-pretix/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace=@ihatestubhub/core --workspace=@ihatestubhub/web
COPY packages/core ./packages/core
COPY apps/web ./apps/web
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/web
ENV PORT=3000
EXPOSE 3000
CMD ["sh", "-c", "npx next start -H 0.0.0.0 -p ${PORT:-3000} apps/web"]
