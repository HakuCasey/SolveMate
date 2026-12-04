"""桌面安装版的本机服务入口。"""

import argparse
import logging
import os
import sys
import threading
import time

import uvicorn

from .main import create_app
from .processes import parent_is_running


def arguments():
    parser = argparse.ArgumentParser(description="Run the SolveMate desktop service.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int)
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--data-directory")
    parser.add_argument("--location-output")
    parser.add_argument("--delete-data")
    parser.add_argument("--store-id")
    values = parser.parse_args()
    if not (values.port or values.data_directory):
        parser.error("--port or --data-directory is required")
    return values


def stop_after_parent_exit(server: uvicorn.Server, parent_pid: int):
    # Uvicorn 启动时会初始化退出状态；先等服务完成启动，避免过早写入的退出信号被覆盖。
    while not server.started:
        time.sleep(0.1)
    while parent_is_running(parent_pid):
        time.sleep(1)
    logging.getLogger(__name__).info("Desktop parent exited; stopping local service.")
    server.should_exit = True


def main():
    values = arguments()
    if values.data_directory:
        from .data_cleanup import run_cleanup_command

        if sys.stdout is not None:
            sys.stdout.reconfigure(encoding="utf-8")
        sys.exit(run_cleanup_command(values))
    logging.basicConfig(
        level=os.environ.get("SOLVEMATE_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(
                startup_progress=lambda: print("data-copy-progress", flush=True),
            ),
            host=values.host,
            port=values.port,
            log_level=os.environ.get("SOLVEMATE_LOG_LEVEL", "info").lower(),
            access_log=False,
        )
    )
    if values.parent_pid:
        threading.Thread(
            target=stop_after_parent_exit,
            args=(server, values.parent_pid),
            daemon=True,
        ).start()
    server.run()


if __name__ == "__main__":
    main()
