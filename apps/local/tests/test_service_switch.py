"""真实发送边界的服务检查；模拟适配器不连接用户账号。"""

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_adapters import FakeHermes, completed
from test_service import HEADERS, FakeAcp, fake_registry, settled
from test_session_context import configure, prompts, question, run
from test_user_data import data, robot_record

from solvemate_local.conversation_queue import ConversationQueue
from solvemate_local.errors import ConnectionError
from solvemate_local.main import create_app
from solvemate_local.service import AiService
from solvemate_local.store import Store
from solvemate_local.user_data import UserData


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "dsh"))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    for cls in (FakeAcp, FakeHermes):
        cls.calls, cls.sessions = [], set()


def confirm(service, request):
    switches = service.session_switches
    plan = switches.plan(request.conversationId, request.connectionId)
    switches.confirm(request.conversationId, request.connectionId, plan["change"])


def test_existing_paused_queue_upgrades_without_prompting_or_losing_pause(tmp_path):
    user = UserData(tmp_path)
    store = Store(tmp_path / "ai")
    service = AiService(store, registry=fake_registry(FakeHermes))
    try:
        user.db.executescript("""
            CREATE TABLE paused_conversation_queues (conversation TEXT PRIMARY KEY);
            INSERT INTO paused_conversation_queues VALUES ('paused');
        """)
        for _ in range(2):
            queue = ConversationQueue(user, service)
            state = queue.state("paused")
            assert state["paused"]
            assert "serviceChange" not in state
    finally:
        asyncio.run(service.close())
        store.close()
        user.close()


def test_selection_cancel_and_switch_back_without_send_never_create_session(tmp_path):
    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(FakeHermes))
        try:
            await configure(service, hermes=True)
            first = await run(service, question("first"))
            switch = question("next", "hermes-local")
            calls = len(FakeHermes.calls)
            plan = service.session_switches.plan(
                switch.conversationId, switch.connectionId
            )
            assert plan["needsConfirmation"]
            assert len(FakeHermes.calls) == calls  # 查看或取消不会调用 Harness。
            with pytest.raises(ConnectionError, match="确认重建"):
                service.create_turn(switch)
            confirm(service, switch)
            assert len(FakeHermes.calls) == calls  # 确认选择也不会创建。
            back = question("still original")
            assert not service.session_switches.plan(
                back.conversationId, back.connectionId
            )["change"]
            confirm(service, back)
            assert service.session_switches.plan(
                switch.conversationId, switch.connectionId
            )["needsConfirmation"]
            result = await run(service, back)
            assert result["externalSessionId"] == first["externalSessionId"]
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


@pytest.mark.parametrize("code", ["harness_error", "request_timeout"])
def test_failed_rebuild_keeps_both_original_bindings_and_protects_uncertain_creation(
    tmp_path, code
):
    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(FakeHermes))
        try:
            await configure(service, hermes=True)
            original = await run(service, question("original"))
            second = question("other service", "hermes-local")
            confirm(service, second)
            await run(service, second)
            back = question("return")
            confirm(service, back)
            old_a = store.binding(back.conversationId, "deepseek-local")
            old_b = store.binding(back.conversationId, "hermes-local")
            adapter = service.registry.connection("deepseek-local")
            original_new = adapter.new_session

            async def fail(*args):
                raise ConnectionError("不能创建会话", code)

            adapter.new_session = fail
            service.create_turn(back)
            failure = await completed(service, back.id)
            assert failure["errorCode"] == code
            assert store.binding(back.conversationId, "deepseek-local") == old_a
            assert store.binding(back.conversationId, "hermes-local") == old_b
            adapter.new_session = original_new
            retry = question("return", userMessageId=back.userMessageId)
            # 创建请求超时不能确定是否生效，禁止再次创建。
            if code == "request_timeout":
                # 超时会断开连接；重新连接后仍须保留创建结果不明的保护。
                await configure(service)
                service.create_turn(retry)
                result = await completed(service, retry.id)
                assert result["errorCode"] == "session_creation_uncertain"
            else:
                result = await run(service, retry)
                assert result["externalSessionId"] != original["externalSessionId"]
                assert (
                    store.turn(original["id"])["externalSessionId"]
                    == original["externalSessionId"]
                )
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_confirmation_survives_restart_and_is_invalid_after_real_service_change(
    tmp_path,
):
    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(FakeHermes))
        try:
            await configure(service, hermes=True)
            await run(service, question("original"))
            second = question("confirmed", "hermes-local")
            confirm(service, second)
            await service.close()
            store.close()
            store = Store(tmp_path)
            service = AiService(store, registry=fake_registry(FakeHermes))
            assert not service.session_switches.plan(
                second.conversationId, second.connectionId
            )["needsConfirmation"]
            await run(service, second)
            back = question("back")
            assert service.session_switches.plan(
                back.conversationId, back.connectionId
            )["needsConfirmation"]
            confirm(service, back)
            await run(service, back)
            assert service.session_switches.plan(
                second.conversationId, second.connectionId
            )["needsConfirmation"]
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def seed(client, ident):
    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    header = next(
        item["value"] for item in fixtures if item["name"] == "ConversationMetadata"
    )
    robot = {**robot_record(), "id": "robot"}
    state = {
        **data(),
        "robots": [robot],
        "defaultRobotId": "robot",
        "conversations": [
            {
                **header,
                "id": ident,
                "status": "active",
                "robotId": "robot",
                "robotIdentity": {
                    "id": "robot",
                    "name": robot["name"],
                    "icon": robot["icon"],
                },
                "aiConfig": {
                    "connectionId": "deepseek-local",
                    "modelId": "opaque-model-a",
                    "reasoningEffort": "",
                },
                "binding": None,
                "bindings": [],
                "messages": [],
                "turns": [],
                "example": False,
            }
        ],
    }
    response = client.put(
        "/local-api/v1/user/state", json={"expectedRevision": 0, "value": state}
    )
    assert response.is_success, response.text


def set_robot(client, selection):
    state = client.get("/local-api/v1/user/state").json()
    state["value"]["robots"][0].update(aiDefaults=selection)
    state["value"]["robots"][0]["revision"] += 1
    result = client.put(
        "/local-api/v1/user/state",
        json={"expectedRevision": state["revision"], "value": state["value"]},
    )
    assert result.is_success, result.text


@pytest.mark.parametrize("target", ["deepseek-local", "hermes-local"])
def test_restored_conversation_uses_saved_native_identity_when_execution_store_is_empty(
    tmp_path, target
):
    app = create_app(
        tmp_path / "ai", user_directory=tmp_path, registry=fake_registry(FakeHermes)
    )
    ident = "one-learning-discussion"
    with TestClient(app, headers=HEADERS) as client:
        seed(client, ident)
        client.portal.call(configure, app.state.ai, True)
        first = question("preserved history")
        assert client.post("/local-api/v1/turns", json=first.model_dump()).is_success
        original = settled(client, first.id)
        assert original["status"] == "completed"

        # 模拟只恢复了正式对话元数据、执行库尚无对应数据的旧对话。
        def restore_metadata_only():
            store = app.state.ai.store
            with store.db:
                store.db.execute("DELETE FROM turns")
                store.db.execute("DELETE FROM bindings")
            for loaded in app.state.ai.connections.loaded.values():
                loaded.clear()

        client.portal.call(restore_metadata_only)
        set_robot(
            client,
            {
                "connectionId": target,
                "modelId": "opaque-model-a"
                if target == "deepseek-local"
                else "custom:school:c-model",
            },
        )
        queue = f"/local-api/v1/user/send-queue/{ident}"
        plan = client.post(queue + "/service-plan", json={}).json()
        switching = target != "deepseek-local"
        assert plan["needsConfirmation"] == switching
        if switching:
            assert plan["change"]["fromSessionId"] == original["externalSessionId"]
            response = client.post(
                queue + "/service-plan",
                json={
                    "confirmation": {
                        "selection": plan["selection"],
                        "change": plan["change"],
                    }
                },
            )
            assert response.is_success, response.text
        second = question("send restored conversation")
        response = client.post(queue, json={"turn": second.model_dump()})
        assert response.is_success, response.text
        result = settled(client, second.id)
        assert result["status"] == "completed", result
        assert (
            result["externalSessionId"] != original["externalSessionId"]
        ) == switching
        assert result["connectionId"] == target


@pytest.mark.parametrize("dispatch", ["resume", "selected"])
def test_queue_checks_latest_robot_service_and_preserves_cancelled_message(
    tmp_path, dispatch
):
    app = create_app(
        tmp_path / "ai", user_directory=tmp_path, registry=fake_registry(FakeHermes)
    )
    ident = "one-learning-discussion"
    with TestClient(app, headers=HEADERS) as client:
        seed(client, ident)
        client.portal.call(configure, app.state.ai, True)
        first = question("first")
        response = client.post("/local-api/v1/turns", json=first.model_dump())
        assert response.is_success, response.text
        original = settled(client, first.id)
        assert original["status"] == "completed"
        queue = f"/local-api/v1/user/send-queue/{ident}"
        set_robot(
            client, {"connectionId": "hermes-local", "modelId": "custom:school:c-model"}
        )
        queued = question("queued text retained")
        response = client.post(queue, json={"turn": queued.model_dump()})
        assert response.is_success, response.text
        state = response.json()
        assert state["paused"] and state["serviceChange"]["needsConfirmation"]
        # 手动暂停后配置改变不应主动弹窗，直到用户再次要求发送。
        app.state.conversation_queue.pause(ident)
        assert "serviceChange" not in client.get(queue).json()

        def send():
            if dispatch == "resume":
                return client.post(queue + "/resume", json={})
            item = client.get(queue).json()["items"][0]
            return client.put(
                queue + "/" + item["id"],
                json={"action": "send", "revision": item["revision"]},
            )

        response = send()
        assert response.is_success, response.text
        assert response.json()["serviceChange"]["needsConfirmation"]
        # 用户取消等于不提交确认，消息与原服务绑定保持不变。
        assert client.get(queue).json()["items"][0]["text"] == queued.text
        assert client.get(f"/local-api/v1/turns/{queued.id}").status_code == 404
        plan = client.post(queue + "/service-plan", json={}).json()
        assert plan["fromName"] == "DSH" and plan["toName"] == "Hermes"
        response = client.post(
            queue + "/service-plan",
            json={
                "confirmation": {
                    "selection": plan["selection"],
                    "change": plan["change"],
                }
            },
        )
        assert response.is_success, response.text
        assert not response.json()["needsConfirmation"]
        assert client.get(f"/local-api/v1/turns/{queued.id}").status_code == 404
        assert send().is_success
        result = settled(client, queued.id)
        assert result["status"] == "completed", result
        assert result["connectionId"] == "hermes-local"
        assert result["externalSessionId"] != original["externalSessionId"]
        assert (
            "first"
            in [
                p["prompt"][0]["text"]
                for method, p in FakeHermes.calls
                if method == "session/prompt"
            ][-1]
        )
        assert client.get(queue).json()["items"] == []


def test_direct_send_rejected_if_service_disappears_after_preflight(tmp_path):
    app = create_app(
        tmp_path / "ai", user_directory=tmp_path, registry=fake_registry(FakeHermes)
    )
    turn = question("服务变化时保留这个问题")
    ident = turn.conversationId
    with TestClient(app, headers=HEADERS) as client:
        seed(client, ident)
        client.portal.call(configure, app.state.ai)
        url = f"/local-api/v1/user/send-queue/{ident}"
        assert client.post(url + "/service-plan", json={}).is_success
        set_robot(
            client, {"connectionId": "hermes-local", "modelId": "custom:school:c-model"}
        )

        def insert(kind, value):
            return {
                "kind": kind,
                "owner": ident,
                "id": value["id"],
                "before": None,
                "after": {"position": 0, "value": value},
            }

        body = {
            "storeId": app.state.user.store_id,
            "changes": [
                insert(
                    "messages",
                    {
                        "id": turn.userMessageId,
                        "turnId": turn.id,
                        "role": "user",
                        "content": turn.text,
                        "createdAt": 1,
                    },
                ),
                insert(
                    "turns",
                    {
                        "id": turn.id,
                        "userMessageId": turn.userMessageId,
                        "status": "running",
                        "submissionStatus": "pending",
                        "phase": "queued",
                        "startedAt": 1,
                        "revision": 1,
                        "connectionId": turn.connectionId,
                        "model": turn.model,
                        "snapshot": None,
                        "dispatch": None,
                        "reportedModelId": None,
                    },
                ),
            ],
            "turn": turn.model_dump(mode="json"),
        }
        saved = client.put("/local-api/v1/user/records", json=body)
        assert saved.is_success, saved.text
        conversation = client.get("/local-api/v1/user/state").json()["value"][
            "conversations"
        ][0]
        assert conversation["messages"][0]["content"] == turn.text
        result = conversation["turns"][0]
        assert result["status"] == "failed" and result["submissionStatus"] == "rejected"
        assert result["errorCode"] == "not_configured"
        assert app.state.conversation_queue._items(ident) == []
        assert client.get(f"/local-api/v1/turns/{turn.id}").status_code == 404


def test_recover_claimed_non_head_item_in_paused_queue(tmp_path):
    app = create_app(
        tmp_path / "ai", user_directory=tmp_path, registry=fake_registry(FakeHermes)
    )
    first, selected = (
        question("保留在队首"),
        question(
            "只发送这一条",
            history=[
                {"id": "before", "role": "assistant", "content": "已准备的上一条回复"}
            ],
        ),
    )
    ident = selected.conversationId
    with TestClient(app, headers=HEADERS) as client:
        seed(client, ident)
        client.portal.call(configure, app.state.ai)
        queue = app.state.conversation_queue
        # 用户在暂停队列中点了第二条发送，保存请求后、本机执行受理前退出。
        with queue.db:
            queue.db.execute(
                "INSERT INTO paused_conversation_queues(conversation) VALUES (?)",
                (ident,),
            )
            for pos, item in enumerate([first, selected]):
                queue.db.execute(
                    "INSERT INTO pending_questions VALUES (?,?,?,1,?,?)",
                    (
                        item.id,
                        ident,
                        pos,
                        "dispatching" if pos else "waiting",
                        item.model_dump_json(),
                    ),
                )
        client.portal.call(queue.recover)
        sent = client.get(f"/local-api/v1/turns/{selected.id}")
        assert sent.is_success, sent.text
        assert settled(client, selected.id)["status"] == "completed"
        client.portal.call(queue.recover)
        state = client.get(f"/local-api/v1/user/send-queue/{ident}").json()
        assert state["paused"]
        assert [item["id"] for item in state["items"]] == [first.id]
        sent_prompts = prompts(FakeAcp)
        assert len(sent_prompts) == 1
        assert "已准备的上一条回复" in sent_prompts[0]
        assert "保留在队首" not in sent_prompts[0]


def test_queue_waits_for_previous_result_if_recovery_write_fails(tmp_path, monkeypatch):
    app = create_app(
        tmp_path / "ai", user_directory=tmp_path, registry=fake_registry(FakeHermes)
    )
    first, second = question("第一轮"), question("请按上面的结果继续")
    ident = first.conversationId
    with TestClient(app, headers=HEADERS) as client:
        seed(client, ident)
        client.portal.call(configure, app.state.ai)
        queue = app.state.conversation_queue

        def unavailable(turn):
            raise sqlite3.OperationalError("database is locked")

        with monkeypatch.context() as patch:
            patch.setattr(queue.executions, "save", unavailable)
            assert client.post(
                "/local-api/v1/turns", json=first.model_dump()
            ).is_success
            assert settled(client, first.id)["status"] == "completed"
            # 执行库有结果，恢复时正式对话仍不可写。
            with queue.db:
                queue.db.execute(
                    "INSERT INTO pending_questions VALUES (?,?,-1,1,'dispatching',?)",
                    (first.id, ident, first.model_dump_json()),
                )
                queue.db.execute(
                    "INSERT INTO pending_questions VALUES (?,?,0,1,'waiting',?)",
                    (second.id, ident, second.model_dump_json()),
                )
            client.portal.call(queue.recover)
            assert queue.state(ident)["paused"]
            assert client.get(f"/local-api/v1/turns/{second.id}").status_code == 404
        client.portal.call(queue.resume, ident)
        assert settled(client, second.id)["status"] == "completed"
        assert queue.executions.turn(ident, first.id)["value"]["status"] == "completed"
        assert len(prompts(FakeAcp)) == 2
