"""监测生成进展，只通知等待较久，不取消第三方任务。"""

import asyncio

GENERATION_WAIT_NOTICE_DELAY = 300


def apply_event(turn, params):
    """将适配器事件应用到当前回复，返回需要保存的进度。"""
    kind = params.get("kind")
    if kind == "text":
        if (
            not params.get("text")
            and not params.get("replace")
            and "committed" not in params
        ):
            return
        if "committed" in params:
            turn["contentCommitted"] = params["committed"]
        text = params.get("text", "")
        turn["content"] = text if params.get("replace") else turn["content"] + text
        phase = "responding"
    elif kind == "received":
        phase = "waiting"
    elif kind == "thinking":
        # 思考增量会重置计时，阶段未变化时无需重复保存。
        if turn["phase"] == "thinking":
            return
        phase = "thinking"
    elif kind == "turn":
        turn["externalTurnId"] = params["externalTurnId"]
        phase = "waiting"
    elif kind == "tool":
        tool_id = params.get("id")
        found = next((tool for tool in turn["tools"] if tool["id"] == tool_id), None)
        if not found:
            found = {
                "id": tool_id,
                "title": params.get("title", "工具调用"),
                "status": "pending",
            }
            turn["tools"].append(found)
            turn["tools"] = turn["tools"][-30:]
        found.update({key: params[key] for key in ["title", "status"] if key in params})
        phase = "tool" if found["status"] in {"pending", "in_progress"} else "waiting"
    else:
        return
    return phase


class Generation:
    def __init__(self, adapter, process, session_id, on_waiting=lambda _: None):
        self.adapter = adapter
        self.process = process
        self.session_id = session_id
        self.on_waiting = on_waiting
        self.timer = None
        self.waiting = False

    def schedule_notice(self):
        if self.timer is not None:
            self.timer.cancel()
        self.timer = asyncio.get_running_loop().call_later(
            GENERATION_WAIT_NOTICE_DELAY, self.show_notice
        )

    def pause_notice(self):
        # 等待用户授权的时间不计入生成等待时间。
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        if self.waiting:
            self.waiting = False
            self.on_waiting(False)

    def show_notice(self):
        self.timer = None
        self.waiting = True
        self.on_waiting(True)

    def update(self, event):
        # 只认本轮会话的实际进展，心跳、空正文及其他会话不会推迟提示。
        if self.timer is None and not self.waiting:
            return
        if (
            event.get("sessionId") != self.session_id
            or event.get("kind") not in {"text", "thinking", "tool", "turn", "received"}
            or (event.get("kind") == "text" and not event.get("text"))
        ):
            return
        self.schedule_notice()
        if self.waiting:
            self.waiting = False
            self.on_waiting(False)

    async def run(self, text, request_id, images=()):
        self.schedule_notice()
        try:
            # 提示计时与原生生成任务相互独立；只有手动停止或服务关闭会取消生成。
            return await self.adapter.prompt(
                self.process,
                self.session_id,
                text,
                request_id=request_id,
                **({"images": images} if images else {}),
            )
        finally:
            self.pause_notice()
