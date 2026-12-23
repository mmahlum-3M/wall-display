FROM python:3.13-alpine
RUN apk add --no-cache tzdata && pip install --no-cache-dir "aiohttp>=3.10,<4"
WORKDIR /app
COPY server.py ha.py ./
COPY static ./static
CMD ["python", "-u", "server.py"]
