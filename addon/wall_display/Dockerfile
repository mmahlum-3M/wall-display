# Not Alpine: the video packages come ready-made for this one.
FROM python:3.13-slim
RUN pip install --no-cache-dir --only-binary=:all: "aiohttp>=3.10,<4" "aiomqtt>=2.3,<3" "aiortc>=1.14,<2"
WORKDIR /app
COPY *.py config.yaml ./
COPY static ./static
CMD ["python", "-u", "server.py"]
