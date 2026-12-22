# Nova Home — server image: dashboard API + CRM + chats (Python) and the
# WhatsApp QR bridge (Node). One container, one volume for data.
# Node for the WhatsApp bridge comes from the official image (no extra apt
# repositories to break the build); Python's slim image already has tzdata.
FROM node:22-bookworm-slim AS node
FROM python:3.12-slim
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && node --version && npm --version

WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
# the passport reader pulls the desktop build of OpenCV, which needs system graphics libraries this image has not got
RUN pip install --no-cache-dir -r backend/requirements.txt \
    && pip uninstall -y opencv-python && pip install --no-cache-dir opencv-python-headless
COPY wa-bridge/package.json wa-bridge/package-lock.json wa-bridge/
RUN cd wa-bridge && npm ci --omit=dev
COPY . .

# data that must survive updates: SQLite DB, chat media, WhatsApp/Telegram sessions, logs
ENV DB_PATH=/data/nova_dashboard.db INBOX_MEDIA_DIR=/data/inbox_media PYTHONUNBUFFERED=1 NOVA_DOCKER=1 TZ=Asia/Tashkent
VOLUME ["/data"]
EXPOSE 8000
COPY deploy/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
CMD ["/entrypoint.sh"]
