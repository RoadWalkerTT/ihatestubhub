FROM node:22-alpine
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/api/package.json ./apps/api/
RUN npm install --workspace=@ihatestubhub/core --workspace=@ihatestubhub/api
COPY packages/core ./packages/core
COPY apps/api ./apps/api
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/api
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
