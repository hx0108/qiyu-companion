# Build from repository root. Keep the interaction schema readers separate
# from the currently running email app until its database upgrade is complete.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
WORKDIR /app/apps/api
USER root
RUN apk add --no-cache ffmpeg
COPY --chown=qiyu:qiyu apps/api/src/ interaction-src/
COPY --chown=qiyu:qiyu apps/api/scripts/verify-email-interaction-bindings.cjs scripts/
USER qiyu
RUN ffmpeg -hide_banner -version >/dev/null
RUN node -e "require('./interaction-src/production/email-interaction-server'); require('./interaction-src/providers/email-interaction-providers'); require('./interaction-src/persistence/postgres-store')"

