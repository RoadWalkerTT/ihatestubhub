FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/bridge-pretix/package.json ./packages/bridge-pretix/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace=@ihatestubhub/core --workspace=@ihatestubhub/api
COPY packages/core ./packages/core
COPY apps/api ./apps/api
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/api
ENV PORT=4000
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
