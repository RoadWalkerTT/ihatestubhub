FROM node:22-alpine
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/web/package.json ./apps/web/
RUN npm install --workspace=@ihatestubhub/core --workspace=@ihatestubhub/web
COPY packages/core ./packages/core
COPY apps/web ./apps/web
RUN npm run build --workspace=@ihatestubhub/core && npm run build --workspace=@ihatestubhub/web
EXPOSE 3000
CMD ["npm", "run", "start", "--workspace=@ihatestubhub/web"]
