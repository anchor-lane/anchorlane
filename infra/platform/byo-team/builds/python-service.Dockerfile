# Anchorlane's Dockerfile for a Python service without one of its own (ADR 0016, ADR 0030).
# Dependencies come from uv.lock, pyproject.toml or requirements.txt. The app starts with the "web"
# line of a Procfile, else `python -m app`, else main.py or app.py.
FROM docker.io/library/python:3.12.16-slim-trixie@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14 AS base

FROM base AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.14@sha256:c27ad011934a5ce853963fef628d402706dac38f6621bf9ccdae416e8fb225e8 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_NO_CACHE=1 UV_PROJECT_ENVIRONMENT=/venv
WORKDIR /app
COPY . .
RUN <<'SH'
set -eu
fail() { printf '\nAnchorlane cannot build this app: %s\nAdd a Dockerfile, or a Procfile with a line "web: <command>".\n\n' "$1" >&2; exit 1; }
if [ -f uv.lock ]; then uv sync --frozen --no-dev --no-editable
elif [ -f pyproject.toml ]; then uv venv -q /venv && VIRTUAL_ENV=/venv uv pip install .
elif [ -f requirements.txt ]; then uv venv -q /venv && VIRTUAL_ENV=/venv uv pip install -r requirements.txt
else fail 'it has no uv.lock, pyproject.toml or requirements.txt'; fi
has() { [ -x "/venv/bin/$1" ]; }
if [ -f Procfile ] && grep -q '^web:' Procfile; then start=$(sed -n 's/^web:[ ]*//p' Procfile | head -1)
elif [ -f app/__main__.py ]; then start='python -m app'
else
  start=
  for name in main app; do
    [ -z "$start" ] && [ -f "$name.py" ] || continue
    if has uvicorn && grep -Eq '^app[ ]*(:[^=]+)?=' "$name.py"; then start="uvicorn $name:app --host 0.0.0.0 --port \$PORT"
    elif has gunicorn && grep -Eq '^app[ ]*(:[^=]+)?=' "$name.py"; then start="gunicorn $name:app --bind 0.0.0.0:\$PORT"
    else start="python $name.py"; fi
  done
  [ -n "$start" ] || fail 'it is not clear how it starts'
fi
python -m compileall -q . || true
printf 'exec %s\n' "$start" > /start.sh
echo "Starts with: $start"
SH

FROM base
# pip is not needed at runtime.
RUN rm -rf /usr/local/lib/python3.12/site-packages/pip* /usr/local/bin/pip*
WORKDIR /app
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 HOST=0.0.0.0
COPY --from=build /venv /venv
COPY --from=build /app ./
COPY --from=build /start.sh /start.sh
USER 10001:10001
CMD ["sh", "/start.sh"]
