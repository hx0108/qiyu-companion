# Build with development/.email-release/candidate as context. The base is the
# inspected running API image so its database queries match the target schema.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
COPY --chown=qiyu:qiyu apps/api/src/ /app/apps/api/src/
COPY --chown=qiyu:qiyu apps/web/ /app/apps/web/
WORKDIR /app/apps/api
USER qiyu
