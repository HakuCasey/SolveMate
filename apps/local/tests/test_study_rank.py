from datetime import date, timedelta

from fastapi.testclient import TestClient
from test_service import HEADERS

from solvemate_local.main import create_app
from solvemate_local.study_rank import HOUR, study_rank


def days(*values):
    return [{"date": day, "milliseconds": hours * HOUR} for day, hours in values]


def test_grace_decay_zero_floor_and_actual_history_is_unchanged():
    history = days(("2026-11-01", 8))
    assert study_rank(history, "2026-11-09") == {
        "milliseconds": 8 * HOUR,
        "restDays": 7,
        "decline": None,
    }
    after = study_rank(history, "2026-11-10")
    assert after == {
        "milliseconds": 7 * HOUR,
        "restDays": 8,
        "decline": {"id": "2026-11-01:1", "graceDays": 7},
    }
    assert study_rank(history, "2026-12-01")["milliseconds"] == 0
    assert history[0]["milliseconds"] == 8 * HOUR
    assert study_rank([], "2026-12-01")["restDays"] == 0


def test_learning_does_not_restore_previous_deductions_and_each_rest_is_counted_once():
    history = days(("2026-11-01", 8), ("2026-11-10", 0.5), ("2026-11-11", 0.5))
    assert study_rank(history[:2], "2026-11-10")["milliseconds"] == 7.5 * HOUR
    assert study_rank(history, "2026-11-11")["milliseconds"] == 8 * HOUR
    assert study_rank(history, "2026-11-11")["decline"] is None
    assert study_rank(history, "2026-11-20")["milliseconds"] == 7 * HOUR
    assert study_rank(history, "2026-11-20")["decline"]["id"] == "2026-11-11:1"


def test_acknowledgement_is_shared_persistent_and_rejects_another_store(tmp_path):
    root = tmp_path / "ai"
    with TestClient(create_app(root), headers=HEADERS) as client:
        user = client.app.state.user
        day = (date.today() - timedelta(days=9)).isoformat()
        with user.db:
            user.db.execute(
                "INSERT INTO study_days VALUES (?,?,?)", (day, "[]", 8 * HOUR)
            )
        summary = client.get("/local-api/v1/user/study").json()
        event = summary["rank"]["decline"]["id"]
        url = "/local-api/v1/user/study/rank-acknowledgement"
        assert (
            client.post(
                url, json={"expectedStoreId": "wrong", "eventId": event}
            ).status_code
            == 409
        )
        for _ in range(2):
            saved = client.post(
                url, json={"expectedStoreId": summary["storeId"], "eventId": event}
            ).json()
            assert saved["rank"]["acknowledged"] == event
        assert saved["days"] == summary["days"]
    with TestClient(create_app(root), headers=HEADERS) as client:
        assert (
            client.get("/local-api/v1/user/study").json()["rank"]["acknowledged"]
            == event
        )
