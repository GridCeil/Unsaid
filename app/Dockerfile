FROM node:22-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY frontend ./frontend
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=5000 APP_ENV=production PUBLIC_POSTING_ENABLED=false
COPY backend/requirements.txt ./backend/requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.2 \
    && python -m pip install --no-cache-dir -r backend/requirements.txt \
    && python -m pip uninstall -y pip
COPY backend ./backend
COPY --from=frontend /build/frontend/dist ./frontend/dist
RUN useradd --create-home --uid 10001 unsaid
USER unsaid
EXPOSE 5000
CMD ["sh", "-c", "exec waitress-serve --host=0.0.0.0 --port=${PORT:-5000} --call backend.server:create_app"]
