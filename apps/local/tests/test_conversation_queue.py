import json
from pathlib import Path
from time import sleep
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_note_images import BINARY, png_bytes
from test_service import (
    HEADERS,
    FakeAcp,
    FakeDshAdapter,
    connect,
    fake_registry,
    payload,
    settled,
)
from test_user_data import data, robot_record

from solvemate_local.main import create_app
from solvemate_local.user_data import UserData


@pytest.mark.parametrize("send_one", [False, True])
def test_waiting_questions_can_be_edited_reordered_and_resumed(
    tmp_path, monkeypatch, send_one
):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    FakeAcp.calls = []
    FakeAcp.sessions = set()
    fixtures = {
        item["name"]: item["value"]
        for item in json.loads(
            (
                Path(__file__).resolve().parents[3]
                / "packages/contracts/fixtures/ai-metadata.json"
            ).read_text(encoding="utf-8")
        )
    }
    robot = {**robot_record(), "id": "teacher"}
    ident = str(uuid4())
    model = "opaque-model-a"
    saved = {
        **data(),
        "robots": [robot],
        "defaultRobotId": "teacher",
        "conversations": [
            {
                **fixtures["ConversationMetadata"],
                "id": ident,
                "status": "active",
                "robotId": "teacher",
                "robotIdentity": {
                    "id": "teacher",
                    "name": robot["name"],
                    "icon": robot["icon"],
                },
                "aiConfig": {
                    "connectionId": "deepseek-local",
                    "modelId": model,
                    "reasoningEffort": "off",
                },
                "binding": None,
                "messages": [],
                "turns": [],
                "example": False,
            }
        ],
    }
    turns = "/local-api/v1/turns"
    queue = f"/local-api/v1/user/send-queue/{ident}"
    first = payload("wait-test", ident)
    second = {
        **payload("second", ident),
        "connectionId": "deepseek-local",
        "model": model,
        "reasoningEffort": "off",
    }
    third = {
        **payload("third", ident),
        "connectionId": "deepseek-local",
        "model": model,
        "reasoningEffort": "off",
    }
    with TestClient(
        create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
    ) as client:
        assert (
            client.put(
                "/local-api/v1/user/state", json={"expectedRevision": 0, "value": saved}
            ).status_code
            == 200
        )
        connect(client)
        histories = {}
        create = client.app.state.ai.create_turn

        def capture_request(request):
            histories[request.id] = [message.id for message in request.history]
            return create(request)

        monkeypatch.setattr(client.app.state.ai, "create_turn", capture_request)
        checkpoints = []
        checkpoint = client.app.state.ai.on_turn_checkpoint

        def capture(turn):
            checkpoints.append(turn)
            checkpoint(turn)

        client.app.state.ai.on_turn_checkpoint = capture
        attachment = client.post(
            "/local-api/v1/user/chat-files",
            params={"name": "queue.txt"},
            content=b"queued file",
            headers=BINARY,
        ).json()
        second["files"] = [attachment]
        assert client.post(turns, json=first).status_code == 202
        for _ in range(200):
            if any(method == "session/prompt" for method, _ in FakeAcp.calls):
                break
            sleep(0.01)
        else:
            pytest.fail("First turn did not reach the fake Harness")
        assert client.post(queue, json={"turn": second}).status_code == 200
        snapshot = client.post(queue, json={"turn": third}).json()
        ids = [second["id"], third["id"]]
        assert [item["id"] for item in snapshot["items"]] == ids
        assert client.post(queue, json={"turn": third}).json() == snapshot
        before_open = client.get(queue).json()
        # 另一服务启动不能暂停队列，也不能替正在生成的会话发送下一条。
        with TestClient(
            create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
        ) as observer:
            assert observer.get(queue).json() == before_open
            assert observer.get(f"{turns}/{first['id']}").json()["status"] == "running"
            assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) == 1
        # 取回是从队列到普通草稿的事务；并发草稿不一致时原件不变。
        rejected = client.put(
            f"{queue}/{second['id']}",
            json={
                "action": "take",
                "revision": 1,
                "expectedDraft": {"text": "stale", "references": []},
            },
        )
        assert rejected.status_code == 409
        assert client.get(queue).json()["items"][0]["id"] == second["id"]
        result = client.put(
            f"{queue}/{second['id']}",
            json={
                "action": "take",
                "revision": 1,
                "expectedDraft": {"text": "", "references": []},
            },
        )
        assert result.status_code == 200, result.text
        draft = next(c for c in result.json()["changes"] if c["kind"] == "drafts")[
            "after"
        ]["value"]
        assert draft["text"] == "second"
        assert draft["files"] == [attachment]
        assert [item["id"] for item in result.json()["items"]] == [third["id"]]
        assert (
            client.get("/local-api/v1/user/state").json()["value"]["drafts"][
                f"conversation:{ident}"
            ]
            == draft
        )
        # 修改后走普通入队接口，使用新消息编号和原附件。
        second = {
            **second,
            "id": str(uuid4()),
            "userMessageId": str(uuid4()),
            "text": "second edited",
        }
        submitted = client.post(
            queue,
            json={
                "turn": second,
                "consumeDraft": {
                    "key": f"conversation:{ident}",
                    "text": "second",
                    "referenceIds": [],
                    "fileIds": [attachment["id"]],
                },
            },
        )
        assert submitted.status_code == 200, submitted.text
        # 取回后重新发送排在队尾，不保留一个不可见的编辑占位。
        ids = [third["id"], second["id"]]
        reordered = client.put(
            f"{queue}/order", json={"expected": ids, "ordered": ids}
        ).json()
        assert [item["id"] for item in reordered["items"]] == ids
        assert client.post(f"{turns}/{first['id']}/cancel", json={}).status_code == 200
        final = settled(client, first["id"])
        recorded = [turn for turn in checkpoints if turn["id"] == first["id"]][-1]
        assert recorded["revision"] == final["revision"]
        assert recorded["status"] == "cancelled"
        assert client.get(queue).json()["paused"]
        if send_one:
            chosen = reordered["items"][1]
            sent = client.put(
                f"{queue}/{chosen['id']}",
                json={"action": "send", "revision": chosen["revision"]},
            )
            assert sent.status_code == 200, sent.text
            assert settled(client, chosen["id"])["status"] == "completed"
            remaining = client.get(queue).json()
            assert remaining["paused"]
            assert [item["id"] for item in remaining["items"]] == [third["id"]]
        assert client.post(f"{queue}/resume", json={}).status_code == 200
        final_id = third["id"] if send_one else second["id"]
        for _ in range(200):
            found = client.get(f"{turns}/{final_id}")
            if found.is_success and found.json().get("status") == "completed":
                break
            sleep(0.01)
        else:
            pytest.fail("The remaining queue did not finish")
        prompts = [
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        ]
        assert len(prompts) == 3
        assert any(attachment["id"] in prompt for prompt in prompts)
        expected = (
            ["second edited", "third"] if send_one else ["third", "second edited"]
        )
        assert all(
            f"【用户消息】\n{text}" in prompt
            for prompt, text in zip(prompts[1:], expected, strict=True)
        )
        assert client.get(queue).json() == {"items": [], "paused": False}
        # 网页从未读取执行流，也没有提交正式对话的任何消息。
        formal = client.get("/local-api/v1/user/state").json()["value"][
            "conversations"
        ][0]
        assert [
            message["content"]
            for message in formal["messages"]
            if message["role"] == "user"
        ] == ["wait-test", *expected]
        # 最后一条出队时，前一条排队问题的回复才刚写入。
        final_question = formal["turns"][-1]["userMessageId"]
        ids = [m["id"] for m in formal["messages"]]
        assert histories[final_id] == ids[: ids.index(final_question)]
        assert formal["messages"][ids.index(final_question) - 1]["role"] == "assistant"
        assert [item["status"] for item in formal["turns"]] == [
            "cancelled",
            "completed",
            "completed",
        ]
        assert next(
            message
            for message in formal["messages"]
            if message["id"] == second["userMessageId"]
        )["files"] == [attachment]
        records = client.get(
            f"/local-api/v1/user/records/execution/{ident}/{second['id']}"
        ).json()
        assert {item["kind"] for item in records["changes"]} == {
            "conversations",
            "turns",
            "messages",
        }
        assert len(records["changes"]) == 4
        assert client.post(queue, json={"turn": second}).json()["items"] == []
        assert len([call for call, _ in FakeAcp.calls if call == "session/prompt"]) == 3

    # 旧版网页关闭时可能只留下执行库中的最终结果。重启应补齐正式记录且不重发。
    user = UserData(tmp_path)
    with user.db:
        for kind, entry in (
            ("turns", final_id),
            ("messages", (third if send_one else second)["userMessageId"]),
            ("messages", final_id + "-assistant"),
        ):
            user.records.put((kind, ident, entry), None)
    user.close()
    with TestClient(
        create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
    ) as reopened:
        state = reopened.get("/local-api/v1/user/state").json()["value"][
            "conversations"
        ][0]
        assert state["messages"] == formal["messages"]
        for actual, expected in zip(state["turns"], formal["turns"], strict=True):
            assert actual["revision"] >= expected["revision"]
            assert {**actual, "revision": expected["revision"]} == expected
    assert len([call for call, _ in FakeAcp.calls if call == "session/prompt"]) == 3


def test_image_only_message_uses_native_image_blocks(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    FakeAcp.calls = []
    FakeAcp.sessions = set()
    registry = fake_registry()
    adapter = registry.adapters[0]
    assert isinstance(adapter, FakeDshAdapter)
    adapter.supports_images = True
    with TestClient(
        create_app(tmp_path / "ai", registry=registry), headers=HEADERS
    ) as client:
        connect(client)
        question = {
            **payload(""),
            "connectionId": "deepseek-local",
            "model": "opaque-model-a",
            "reasoningEffort": "off",
        }
        path = "/local-api/v1/user/chat-images"
        image = client.post(path, content=png_bytes(), headers=BINARY).json()["name"]
        question["imageIds"] = [image]
        turns = "/local-api/v1/turns"
        result = client.post(turns, json=question)
        assert result.status_code == 202, result.text
        turn = settled(client, question["id"])
        assert turn["status"] == "completed", turn
        assert turn["text"] == ""
        assert turn["imageIds"] == [image]
        prompt = next(
            params["prompt"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        )
        assert prompt[1]["type"] == "image" and prompt[1]["mimeType"] == "image/png"


def test_take_and_legacy_edit_recovery_preserve_all_drafts(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from solvemate_local.conversation_queue import ConversationQueue
    from solvemate_local.models import TurnRequest
    from solvemate_local.user_data import UserDataError

    user = UserData(tmp_path)
    fixture = next(
        item["value"]
        for item in json.loads(
            (
                Path(__file__).resolve().parents[3]
                / "packages/contracts/fixtures/ai-metadata.json"
            ).read_text(encoding="utf-8")
        )
        if item["name"] == "ConversationMetadata"
    )
    ident = "draft-queue-test"
    current = {
        "text": "已有草稿",
        "references": [],
        "files": [{"id": "c" * 32, "name": "original.txt", "size": 1}],
    }
    initial = {
        **data(),
        "conversations": [
            {
                **fixture,
                "id": ident,
                "status": "active",
                "binding": None,
                "messages": [],
                "turns": [],
                "example": False,
            }
        ],
        "drafts": {f"conversation:{ident}": current},
    }
    user.save(initial, 0)
    ai = SimpleNamespace(
        steering_turn=lambda _: None,
        store=SimpleNamespace(turn_revisions=list, conversation_turns=lambda _: []),
    )
    queue = ConversationQueue(user, ai)
    request = TurnRequest.model_validate(payload("取回的内容", ident)).model_dump(
        mode="json"
    )
    request["files"] = [{"id": "a" * 32, "name": "queued.txt", "size": 2}]
    request["imageIds"] = ["b" * 64 + ".png"]
    request["readingContext"] = {
        "title": "原阅读位置",
        "content": "正文",
        "note": {"noteId": "n", "revision": 1},
        "selection": None,
        "quoteKind": "selection",
    }
    resource = {"id": "instructions", "title": "技能指令", "content": "指令"}
    request["research"] = {
        "kind": "skill-trial",
        "skillId": "s",
        "skillTitle": "技能",
        "instructions": resource,
        "template": {**resource, "id": "template"},
    }
    with user.db:
        user.db.execute(
            "INSERT INTO pending_questions VALUES (?,?,0,1,'waiting',?)",
            (request["id"], ident, json.dumps(request)),
        )
    # 保存异常必须回滚，队列与原草稿均保持不变。
    with monkeypatch.context() as patch:
        patch.setattr(
            user,
            "_check_chat_changes",
            lambda _: (_ for _ in ()).throw(UserDataError("save failed")),
        )
        with pytest.raises(UserDataError, match="save failed"):
            queue.take(ident, request["id"], 1, current)
    assert len(queue._items(ident)) == 1
    assert (
        user.records.entry(("drafts", "", f"conversation:{ident}"))["value"] == current
    )
    changes = queue.take(ident, request["id"], 1, current)
    draft = changes[-1]["after"]["value"]
    assert draft["savedDrafts"] == [current]
    for key in ("text", "files", "imageIds", "readingContext", "research"):
        assert draft[key] == request[key]
    assert queue._items(ident) == []
    with pytest.raises(UserDataError):
        queue.take(ident, request["id"], 1, current)
    # 旧版持久化 editing 在启动恢复时转为同一种草稿，不调度发送。
    request["id"] = str(uuid4())
    request["text"] = "旧版编辑内容"
    with user.db:
        user.db.execute(
            "INSERT INTO pending_questions VALUES (?,?,0,1,'editing',?)",
            (request["id"], ident, json.dumps(request)),
        )
    queue.recover()
    restored = user.records.entry(("drafts", "", f"conversation:{ident}"))["value"]
    assert restored["text"] == "旧版编辑内容"
    assert len(restored["savedDrafts"]) == 2
    queue.recover()
    assert (
        user.records.entry(("drafts", "", f"conversation:{ident}"))["value"] == restored
    )
    assert queue._items(ident) == []
    # 读取完整用户数据也必须通过合同校验。
    assert user.state_snapshot()["value"]["drafts"][f"conversation:{ident}"] == restored
    user.close()


def test_retry_freezes_history_before_original_question(tmp_path):
    from types import SimpleNamespace

    from solvemate_local.conversation_queue import ConversationQueue
    from solvemate_local.models import TurnRequest

    user = UserData(tmp_path)
    queue = ConversationQueue(
        user, SimpleNamespace(image_paths=lambda _: [], validate_files=lambda _: None)
    )
    ident = "retry"
    turn = TurnRequest.model_validate(
        {
            **payload("原问题", ident),
            "history": [{"role": "assistant", "content": "过期的页面历史"}],
        }
    )
    reference = {
        "title": "原阅读位置",
        "content": "正文",
        "note": {"noteId": "n", "revision": 1},
        "selection": None,
        "quoteKind": "selection",
    }
    attachment = {"id": "c" * 32, "name": "original.txt", "size": 1}

    def message(position, message_id, content, **fields):
        user.records.put(
            ("messages", ident, message_id),
            {
                "position": position,
                "value": {
                    "id": message_id,
                    "role": "user",
                    "content": content,
                    **fields,
                },
            },
        )

    with user.db:
        for i in range(25):
            message(i, str(i), "旧消息")
        message(24, "24", "截掉" + "📖" * 5000, reference=reference, files=[attachment])
        message(25, turn.userMessageId, turn.text)
        message(26, "later", "后续问题")
        user.records.put(
            ("turns", ident, turn.id),
            {
                "position": 0,
                "value": {"userMessageId": turn.userMessageId, "status": "running"},
            },
        )
        queue.stage(turn)
        message(24, "24", "首次提交后历史变化")
        queue.stage(turn)
    user.close()
    # 服务重开后仍应从原待发记录读取，不能用已变化的对话重算。
    user = UserData(tmp_path)
    row = user.db.execute(
        "SELECT value FROM pending_questions WHERE id=?", (turn.id,)
    ).fetchone()
    user.close()
    history = TurnRequest.model_validate_json(row[0]).history
    assert [m.id for m in history] == [str(i) for i in range(1, 25)]
    assert history[-1].content == "📖" * 5000
    assert history[-1].references[0].note["noteId"] == "n"
    assert history[-1].files[0].name == "original.txt"
