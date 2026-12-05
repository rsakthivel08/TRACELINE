# Traceline needs a long-running Node process: it keeps a SQLite database on disk
# and spawns local toolchains to verify patches, so it is packaged as a container.
FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Python is used by the verification sandbox; Go and the JDK are optional and
# would each add hundreds of MB to the image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/server.js ./server.js

# Mount a volume here to keep accounts, incidents and saved tokens across deploys.
RUN mkdir -p /app/data

EXPOSE 3000
CMD ["node", "server.js"]
