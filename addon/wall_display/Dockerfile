FROM python:3.13-alpine
RUN apk add --no-cache tzdata && pip install --no-cache-dir "aiohttp>=3.10,<4" "aiomqtt>=2.3,<3"
WORKDIR /app
COPY *.py config.yaml ./
COPY static ./static
CMD ["python", "-u", "server.py"]
