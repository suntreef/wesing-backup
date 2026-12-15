#!/bin/sh
# 以 root 启动只为修数据卷权限，随后降权到 app 用户运行主进程。
set -e
if [ "$(id -u)" = "0" ]; then
    mkdir -p /data
    # 老版本容器以 root 写过数据卷：属主不对时递归改一次，之后每次启动跳过
    if [ "$(stat -c %u /data)" != "10001" ]; then
        chown -R 10001:10001 /data || true
    fi
    if command -v setpriv >/dev/null 2>&1; then
        exec setpriv --reuid=10001 --regid=10001 --clear-groups "$@"
    fi
    exec su app -s /bin/sh -c 'exec "$@"' sh "$@"
fi
exec "$@"
