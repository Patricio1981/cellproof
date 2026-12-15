# syntax=docker/dockerfile:1.7
# nexus-swarm-engine image. Build context = repository root:
#   docker build -f apps/engine/Dockerfile -t cellproof-engine .
# (BuildKit applies apps/engine/Dockerfile.dockerignore automatically; with flyctl pass
#  --ignorefile apps/engine/Dockerfile.dockerignore — see apps/engine/README.md.)
FROM node:24-slim

WORKDIR /repo
RUN corepack enable

COPY . .
# Never trust host artefacts that slipped through the ignore file.
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && find . -path ./node_modules -prune -o -name '.env' -type f -exec rm -f {} +

RUN CI=1 pnpm install --frozen-lockfile --config.strict-dep-builds=false \
 && pnpm --filter @cellproof/contracts build \
 && pnpm --filter @cellproof/engine build \
 && if [ -f apps/ui/package.json ]; then pnpm --filter "./apps/ui" build; else echo "apps/ui not present: API-only image"; fi

ENV NODE_ENV=production \
    PORT=8080 \
    BENCHMARKS_DIR=/repo/benchmarks \
    REPLAYS_DIR=/repo/apps/engine/replays

EXPOSE 8080
USER node
CMD ["node", "apps/engine/dist/server.js"]
