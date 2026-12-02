# OncoTimeline backend (FastAPI). Build context: ./backend
# ROOT in app/siim.py is parents[2] of app/siim.py -> /srv, so data/ lives at /srv/data (bind-mounted).
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /srv/backend
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
RUN uv sync --frozen --no-dev
RUN mkdir -p /srv/data && chmod 777 /srv/data
ENV PATH="/srv/backend/.venv/bin:$PATH"
EXPOSE 8001
# ONE worker on purpose: the rate limiter and the spend counter live in process memory.
# --no-proxy-headers: uvicorn must NOT rewrite request.client from X-Forwarded-For. The Settings API trusts request.client
# (localhost only); public.client_ip() reads X-Forwarded-For itself when TRUST_PROXY=1.
# Run the venv's uvicorn directly (same as `uv run uvicorn`, but no sync/cache write at start, works as non-root).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1", "--no-proxy-headers"]
