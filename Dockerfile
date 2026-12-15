FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# tzdata + TZ：容器默认是 UTC，不设时区的话每日掉落日期和消息时间都会差 8 小时
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tzdata \
    && rm -rf /var/lib/apt/lists/*

# 非 root 运行：entrypoint 先修 /data 属主再降权到 app
RUN groupadd --gid 10001 app && useradd --uid 10001 --gid 10001 --create-home app

COPY core.py kg_app.py ./
COPY static ./static
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV KG_NO_BROWSER=1
ENV KG_DATA_DIR=/data
ENV GUEST_PORT=8766
ENV TZ=Asia/Shanghai
RUN ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && echo "Asia/Shanghai" > /etc/timezone
RUN mkdir -p /data && chown 10001:10001 /data
WORKDIR /data
VOLUME /data
EXPOSE 8765 8766

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/sw.js', timeout=4)"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["python", "/app/kg_app.py", "--host", "0.0.0.0", "--port", "8765"]
