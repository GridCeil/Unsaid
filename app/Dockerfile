FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY frontend ./frontend
RUN npm run build

FROM python:3.12-alpine@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=5000 APP_ENV=production PUBLIC_POSTING_ENABLED=false
RUN apk upgrade --no-cache
COPY backend/requirements.txt ./backend/requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.2 \
    && python -m pip install --no-cache-dir -r backend/requirements.txt \
    && python -m pip uninstall -y pip
COPY backend ./backend
COPY --from=frontend /build/frontend/dist ./frontend/dist
RUN adduser -D -u 10001 unsaid
USER unsaid
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["python", "-c", "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:'+os.getenv('PORT','5000')+'/api/health', timeout=4)"]
CMD ["sh", "-c", "exec waitress-serve --host=0.0.0.0 --port=${PORT:-5000} --max-request-body-size=8192 --call backend.server:create_app"]
