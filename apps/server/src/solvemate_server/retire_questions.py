"""发布升级时撤下包含旧题目库的不可变版本，不再恢复或公开这些 ZIP。"""

import json

from .models import PublishedCatalog


def retained_catalog(raw, manifest_bytes):
    # 先校验标识与目录结构，再读取版本文件，避免把目录字段当任意路径使用。
    value = json.loads(raw)
    for course in value.get("courses", []):
        for dates in course.get("publication_dates", {}).values():
            dates.pop("questions", None)
    previous = PublishedCatalog.model_validate(value)
    courses, retired = [], []
    for course in previous.courses:
        versions = []
        for version in course.versions:
            manifest = json.loads(manifest_bytes(course.course.id, version))
            if any(f.get("kind") == "questions" for f in manifest.get("files", [])):
                retired.append((course.course.id, version))
            else:
                versions.append(version)
        if not versions:
            continue
        latest = (
            course.latest_version if course.latest_version in versions else versions[-1]
        )
        manifest = json.loads(manifest_bytes(course.course.id, latest))
        courses.append(
            {
                **course.model_dump(),
                "course": manifest["course"],
                "versions": versions,
                "latest_version": latest,
                "publication_dates": {
                    v: d for v, d in course.publication_dates.items() if v in versions
                },
            }
        )
    return PublishedCatalog.model_validate(
        {**previous.model_dump(), "courses": courses}
    ), retired
