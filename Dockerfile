# The sandbox demo: the Strapi 5 app in demo/ with the plugin packed from this repository.
# Build from the repository root: docker build -t tribunedesk-strapi-demo .

FROM node:24-bookworm-slim AS plugin
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY admin admin
COPY server server
COPY bin bin
COPY README.md README.pl.md LICENSE CHANGELOG.md ./
RUN npm run build && mkdir /pack && npm pack --pack-destination /pack

FROM node:24-bookworm-slim
WORKDIR /app
ENV STRAPI_TELEMETRY_DISABLED=true
COPY demo/package.json demo/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=plugin /pack/ /tmp/pack/
RUN npm install --no-save --no-audit --no-fund /tmp/pack/strapi-plugin-tribunedesk-*.tgz && rm -rf /tmp/pack
COPY demo/ ./
ENV NODE_ENV=production
RUN npm run build && mkdir -p public/uploads && chown -R node:node /app/public /app/.strapi 2>/dev/null || true
USER node
EXPOSE 1337
CMD ["node", "node_modules/@strapi/strapi/bin/strapi.js", "start"]
