FROM python:3.11-slim AS base

# 环境准备
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    FFMPEG_DIR=/usr/bin \
    FFMPEG_LOCATION=/usr/bin

WORKDIR /app

# 安装系统依赖与 ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# 复制依赖并安装
COPY requirements.txt ./
RUN python -m pip install -r requirements.txt

# 复制应用代码
COPY server.py ./
COPY skip.js ./

# 下载目录
RUN mkdir -p /app/downloads
VOLUME ["/app/downloads"]

EXPOSE 8787

CMD ["python", "server.py"]

