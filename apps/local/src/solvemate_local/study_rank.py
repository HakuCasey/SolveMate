"""由学习日期推导段位，真实学习时长不随休息扣减。"""

import json
from datetime import date
from importlib.resources import files

POLICY = json.loads(
    files("solvemate_local")
    .joinpath("schemas/study-policy.json")
    .read_text(encoding="utf-8")
)
HOUR = 3_600_000


def study_rank(days, today):
    current = date.fromisoformat(today)
    balance = 0
    last = None
    decline = None
    declined_from = 0

    def level(value):
        return sum(value >= hours * HOUR for hours in POLICY["rankHours"])

    def rest_until(end):
        nonlocal balance, decline, declined_from
        if last is None:
            return 0
        # 当天尚未结束，不把今天算成完整休息日。
        resting = max(0, (end - last).days - 1)
        before = level(balance)
        balance = max(
            0,
            balance
            - max(0, resting - POLICY["graceDays"]) * POLICY["decayHoursPerDay"] * HOUR,
        )
        after = level(balance)
        if after < before:
            decline = {
                "id": f"{last.isoformat()}:{after}",
                "graceDays": POLICY["graceDays"],
            }
            declined_from = before
        return resting

    for day in sorted(days, key=lambda item: item["date"]):
        when = date.fromisoformat(day["date"])
        if when > current or day["milliseconds"] <= 0:
            continue
        rest_until(when)
        balance += day["milliseconds"]
        if decline and level(balance) >= declined_from:
            decline = None
        last = when
    rest_days = rest_until(current)
    return {"milliseconds": balance, "restDays": rest_days, "decline": decline}
