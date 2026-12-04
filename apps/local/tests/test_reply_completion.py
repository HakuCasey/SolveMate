"""无网页订阅时仍保存回复，并在重开时修复旧版遗留的执行状态。"""

from copy import deepcopy

from fastapi.testclient import TestClient
from test_metadata import FIXTURES
from test_service import HEADERS, connect, fake_registry, payload, settled
from test_user_data import data, robot_record

from solvemate_local.main import create_app


def test_completion_is_saved_without_events_and_stale_state_recovers_on_restart(
    tmp_path,
):
    metadata = deepcopy(
        next(
            item["value"] for item in FIXTURES if item["name"] == "ConversationMetadata"
        )
    )
    robot = {**robot_record(), "id": "teacher"}
    saved = {
        **data(),
        "robots": [robot],
        "defaultRobotId": robot["id"],
        "conversations": [
            {
                **metadata,
                "id": "closed-browser",
                "robotId": robot["id"],
                "robotIdentity": {
                    "id": robot["id"],
                    "name": robot["name"],
                    "icon": robot["icon"],
                },
                "aiConfig": {
                    "connectionId": "deepseek-local",
                    "modelId": "opaque-model-a",
                    "reasoningEffort": "off",
                },
                "binding": None,
                "messages": [],
                "turns": [],
                "example": False,
            }
        ],
    }
    with TestClient(
        create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
    ) as client:
        assert (
            client.put(
                "/local-api/v1/user/state", json={"value": saved, "expectedRevision": 0}
            ).status_code
            == 200
        )
        connect(client)
        request = payload("reply without browser subscription", "closed-browser")
        assert client.post("/local-api/v1/turns", json=request).status_code == 202
        result = settled(client, request["id"])
        assert result["status"] == "completed"
        state = client.get("/local-api/v1/user/state").json()
        conversation = state["value"]["conversations"][0]
        assert conversation["turns"][-1]["status"] == "completed"
        assert conversation["messages"][-1]["content"] == result["content"]
        # 模拟旧版保存过的残留 running，原生执行结果仍完整保留。
        stale = deepcopy(state["value"])
        stale["conversations"][0]["turns"][-1]["status"] = "running"
        # 旧缺陷保留的是更早的执行版本，不伪造同一版本的不同状态。
        stale["conversations"][0]["turns"][-1]["revision"] -= 1
        stale["conversations"][0]["messages"][-1]["content"] = "partial"
        client.app.state.user.save(stale, state["revision"])
    with TestClient(
        create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
    ) as client:
        restored = client.get("/local-api/v1/user/state").json()["value"][
            "conversations"
        ][0]
        assert restored["turns"][-1]["status"] == "completed"
        assert restored["messages"][-1]["content"] == result["content"]
