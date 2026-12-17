FROM python:3.11-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt

FROM base AS test
COPY requirements-dev.txt .
RUN python -m pip install --no-cache-dir -r requirements-dev.txt
COPY app/ app/
COPY tests/ tests/
CMD ["python", "-m", "pytest", "-q"]

FROM base AS runtime
RUN groupadd --gid 10001 shareapp && useradd --uid 10001 --gid shareapp --no-create-home shareapp \
    && install -d -m 0700 -o shareapp -g shareapp /data
COPY app/ app/
ENV DATABASE_PATH=/data/secrets.db
USER shareapp
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 CMD ["python", "-m", "app.healthcheck"]
CMD ["gunicorn", "--no-control-socket", "--preload", "--workers", "4", "--threads", "2", "--bind", "0.0.0.0:5000", "--access-logfile", "-", "--access-logformat", "%(m)s %(s)s %(D)s", "app.main:create_app()"]
