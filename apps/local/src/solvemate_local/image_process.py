"""从本机服务运行可取消的图片合成与 OCR 进程。"""

import asyncio
import os
import signal
import sys
from pathlib import Path

from .processes import process_options, stop_process_tree


async def run_image_process(action, folder, value, cwd, timeout, *, base=None):
    args = (
        [sys.executable, "--image-pdf-worker"]
        if getattr(sys, "frozen", False)
        else [sys.executable, "-m", "solvemate_local.image_pdf"]
    )
    environment = dict(os.environ)
    if not getattr(sys, "frozen", False):
        environment["PYTHONPATH"] = os.pathsep.join(
            filter(
                None,
                (
                    str(Path(__file__).resolve().parents[1]),
                    environment.get("PYTHONPATH"),
                ),
            )
        )
    launch = asyncio.create_task(
        asyncio.create_subprocess_exec(
            *args,
            action,
            str(folder),
            str(value),
            str(os.getpid()),
            *([str(base)] if base else []),
            cwd=cwd,
            env=environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            **process_options(),
        )
    )

    async def stop(process):
        if process.returncode is None:
            await stop_process_tree(process, getattr(signal, "SIGKILL", signal.SIGTERM))
            if process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
            await process.communicate()

    try:
        process = await asyncio.shield(launch)
    except asyncio.CancelledError:
        # 启动与停止同时发生时，也要等到拿到子进程句柄再清理。
        await stop(await launch)
        raise
    try:
        output, errors = await asyncio.wait_for(process.communicate(), timeout)
        return process.returncode, output, errors
    finally:
        await stop(process)
