"""短计时验证等待提示、后续输出和手动停止，不调用第三方 Harness。"""

import asyncio
import sys
from types import SimpleNamespace

import pytest
from test_adapters import completed
from test_service import FakeAcp, fake_registry, payload

from solvemate_local import generation
from solvemate_local.errors import ConnectionError
from solvemate_local.generation import Generation
from solvemate_local.models import ConnectionConfig, TurnRequest
from solvemate_local.service import AiService
from solvemate_local.store import Store


@pytest.fixture(autouse=True)
def short_notice_delay(monkeypatch):
    monkeypatch.setattr(generation, "GENERATION_WAIT_NOTICE_DELAY", 0.15)


def control_loop_time(monkeypatch):
    loop = asyncio.get_running_loop()
    current = loop.time()
    monkeypatch.setattr(loop, "time", lambda: current)

    async def advance(seconds):
        nonlocal current
        current += seconds
        tick = loop.create_future()
        loop.call_at(current, tick.set_result, None)
        await tick

    return advance


@pytest.mark.parametrize("kind", ["text", "thinking", "tool", "turn", "received"])
def test_real_progress_restarts_notice_timer(kind, monkeypatch):
    async def exercise():
        advance = control_loop_time(monkeypatch)
        notices = []

        async def prompt(*args, **kwargs):
            for _ in range(6):
                await advance(0.1)
                execution.update({"sessionId": "original", "kind": kind, "text": "a"})
                assert not notices
            return "completed"

        execution = Generation(
            SimpleNamespace(prompt=prompt), None, "original", notices.append
        )
        assert await execution.run("question", "request") == "completed"
        await advance(1)
        assert not notices
        assert execution.timer is None

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "event",
    [
        {"sessionId": "original", "kind": "heartbeat"},
        {"sessionId": "another", "kind": "text", "text": "other conversation"},
        {"sessionId": "original", "kind": "text", "text": ""},
    ],
)
def test_notice_does_not_stop_generation_and_ignores_non_progress(event, monkeypatch):
    async def exercise():
        advance = control_loop_time(monkeypatch)
        notices = []

        async def prompt(*args, **kwargs):
            await advance(0.1)
            execution.update(event)
            await advance(0.1)
            assert notices == [True]
            await advance(10)
            assert notices == [True]  # 不反复提醒，也不设新的停止期限。
            execution.update(
                {"sessionId": "original", "kind": "text", "text": "后续正文"}
            )
            assert notices == [True, False]
            return "completed"

        execution = Generation(
            SimpleNamespace(prompt=prompt), None, "original", notices.append
        )
        assert await execution.run("question", "request") == "completed"
        assert execution.timer is None

    asyncio.run(exercise())


def test_native_error_is_reported_without_being_replaced_by_inactivity(monkeypatch):
    async def exercise():
        advance = control_loop_time(monkeypatch)
        notices = []

        async def prompt(*args, **kwargs):
            await advance(0.2)
            raise ConnectionError("native connection closed", "host_stopped")

        execution = Generation(
            SimpleNamespace(prompt=prompt), None, "original", notices.append
        )
        with pytest.raises(ConnectionError) as failed:
            await execution.run("question", "request")
        assert failed.value.code == "host_stopped"
        assert notices == [True, False]
        await advance(1)
        assert execution.timer is None

    asyncio.run(exercise())


def test_service_continues_after_notice_and_manual_stop_still_works(
    tmp_path, monkeypatch
):
    async def exercise():
        advance = control_loop_time(monkeypatch)

        class TimedAcp(FakeAcp):
            mode = "quiet"

            async def call(self, method, params, timeout=40):
                if method != "session/prompt":
                    return await super().call(method, params, timeout)
                assert timeout is None
                self.calls.append((method, params))
                sid = params["sessionId"]
                self.emit(sid, "已经收到的正文。")
                self.waiters[sid] = asyncio.Event()
                await advance(generation.GENERATION_WAIT_NOTICE_DELAY * 2)
                await self.waiters[sid].wait()
                if self.mode == "manual":
                    return {"stopReason": "cancelled"}
                self.emit(sid, "后续正文和[课件](output/lesson.pptx)。")
                return {"stopReason": "end_turn"}

        async def wait_for_notice(ident):
            for _ in range(100):
                if service.jobs.get(ident, {}).get("waitingForProgress"):
                    return service.public_turn(store.turn(ident))
                await asyncio.sleep(0)
            pytest.fail("Waiting notice was not published")

        monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
        TimedAcp.calls, TimedAcp.sessions = [], set()
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(dsh_factory=TimedAcp))
        try:
            await service.save_settings(
                ConnectionConfig(executablePath=sys.executable, model="opaque-model-a")
            )
            request = TurnRequest.model_validate(payload())
            service.create_turn(request)
            waiting = await wait_for_notice(request.id)
            assert waiting["status"] == "running"
            assert waiting["content"] == "已经收到的正文。"
            assert not waiting["error"]
            sid = waiting["externalSessionId"]
            assert store.turn(request.id)["waitingForProgress"]
            # 重连订阅仍能读取提示，提示没有结束 SSE 或替换原生会话。
            stream = service.stream(request.id)
            assert '"waitingForProgress": true' in await anext(stream)
            assert not any(method == "session/cancel" for method, _ in TimedAcp.calls)
            # 空增量不能让等待提示消失。授权期间暂停计时，处理完再重新计时。
            service.update(
                {"sessionId": sid, "kind": "text", "text": ""}, "deepseek-local"
            )
            assert store.turn(request.id)["waitingForProgress"]
            approval = asyncio.create_task(
                service.permission(
                    {
                        "sessionId": sid,
                        "options": [
                            {"kind": "allow_once", "optionId": "once", "name": "Once"}
                        ],
                    },
                    "deepseek-local",
                )
            )
            await asyncio.sleep(0)
            await advance(1)
            pending = store.turn(request.id)
            assert pending["phase"] == "permission"
            assert not pending.get("waitingForProgress")
            service.decide(request.id, pending["permissions"][0]["id"], "once")
            assert await approval == "once"
            await advance(0.1)
            assert not store.turn(request.id).get("waitingForProgress")
            await advance(0.1)
            assert store.turn(request.id)["waitingForProgress"]
            process = service.generations[request.id].process
            process.on_update(
                {"sessionId": sid, "update": {"sessionUpdate": "agent_thought_chunk"}}
            )
            assert not service.public_turn(store.turn(request.id))["waitingForProgress"]
            process.on_update(
                {"sessionId": sid, "update": {"sessionUpdate": "agent_thought_chunk"}}
            )
            await advance(generation.GENERATION_WAIT_NOTICE_DELAY * 2)
            assert service.public_turn(store.turn(request.id))["waitingForProgress"]
            service.update(
                {
                    "sessionId": sid,
                    "kind": "tool",
                    "id": "build-ppt",
                    "title": "生成课件",
                    "status": "completed",
                },
                "deepseek-local",
            )
            after_tool = service.public_turn(store.turn(request.id))
            assert not after_tool["waitingForProgress"]
            assert after_tool["tools"][-1]["status"] == "completed"
            assert after_tool["content"] == "已经收到的正文。"
            process.waiters[sid].set()
            result = await completed(service, request.id)
            assert result["status"] == "completed", result
            assert (
                result["content"]
                == "已经收到的正文。后续正文和[课件](output/lesson.pptx)。"
            )
            assert result["externalSessionId"] == sid
            assert not result.get("waitingForProgress")
            final_event = await anext(stream)
            assert (
                "lesson.pptx" in final_event and '"status": "completed"' in final_event
            )
            await stream.aclose()
            assert store.connections()["deepseek-local"]["enabled"]
            assert not service.generations
            TimedAcp.mode = "manual"
            next_request = TurnRequest.model_validate(
                payload(conversation_id=request.conversationId)
            )
            service.create_turn(next_request)
            await wait_for_notice(next_request.id)
            # 停止请求没有送出时，原生任务仍在运行，需要允许再次停止。
            adapter = service.generations[next_request.id].adapter

            async def rejected(*args):
                raise ConnectionError("cancel failed")

            with monkeypatch.context() as patch:
                patch.setattr(adapter, "cancel", rejected)
                with pytest.raises(ConnectionError, match="cancel failed"):
                    await service.cancel(next_request.id)
            active = store.turn(next_request.id)
            assert active["status"] == "running" and active["phase"] != "stopping"
            await advance(generation.GENERATION_WAIT_NOTICE_DELAY * 2)
            assert store.turn(next_request.id)["waitingForProgress"]
            await service.cancel(next_request.id)
            stopped = await completed(service, next_request.id)
            assert stopped["status"] == "cancelled"
            assert stopped["content"] == "已经收到的正文。"
            assert any(method == "session/cancel" for method, _ in TimedAcp.calls)
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_service_close_cancels_local_wait_and_clears_notice(monkeypatch):
    async def exercise():
        advance = control_loop_time(monkeypatch)
        entered = asyncio.Event()
        finished = asyncio.Event()
        notices = []

        async def prompt(*args, **kwargs):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                finished.set()

        execution = Generation(
            SimpleNamespace(prompt=prompt), None, "original", notices.append
        )
        task = asyncio.create_task(execution.run("question", "request"))
        await entered.wait()
        await advance(0.2)
        assert notices == [True]
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert finished.is_set() and notices == [True, False]
        await advance(1)
        assert execution.timer is None

    asyncio.run(exercise())
