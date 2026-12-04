/** 仅用于旧缓存升级；正式用户数据由本机服务清理。 */
type Saved = Record<string, unknown>;

/** 旧机器人能力先按当前目录规范化，目录比较与整份数据升级使用同一规则。 */
export function retireRobotQuestionCapability(robot: Saved): Saved {
  const skills = robot.skills as string[];
  return skills.includes("questions")
    ? { ...robot, skills: skills.filter((skill) => skill !== "questions") }
    : robot;
}
function object(value: unknown): value is Saved {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function target(value: unknown): boolean {
  return (
    object(value) &&
    (value.kind === "questions" ||
      value.kind === "question" ||
      ("questionId" in value &&
        ("materialId" in value || "courseId" in value)) ||
      (typeof value.materialId === "string" &&
        value.materialId.endsWith(":questions")))
  );
}
export function hasRetiredQuestion(value: unknown): boolean {
  return (
    target(value) ||
    (Array.isArray(value)
      ? value.some(hasRetiredQuestion)
      : object(value) && Object.values(value).some(hasRetiredQuestion))
  );
}
export function retireQuestionLibrary(saved: Saved): Saved {
  const conversations = saved.conversations as Saved[];
  const removed = new Set(
    conversations.filter(hasRetiredQuestion).map((c) => c.id),
  );
  const expiredKey = (key: string) =>
    key.startsWith("question:") ||
    key.includes(":questions") ||
    removed.has(key) ||
    removed.has(key.replace(/^conversation:/, "")) ||
    (key.startsWith("content:") && key.includes('"questions"'));
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value))
      return value
        .filter(
          (item) =>
            !target(item) &&
            !(
              object(item) &&
              (removed.has(item.conversationId) ||
                (object(item.message) &&
                  removed.has(item.message.conversationId)) ||
                [item.selection, item.material, item.source].some(target))
            ),
        )
        .map(clean);
    if (!object(value)) return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (key === "notes" && Array.isArray(item))
          return [[key, item.map(clean)]];
        if (
          key === "answerVisible" ||
          (key === "questionId" && "courseId" in value) ||
          (["source", "excerpt", "reference"].includes(key) &&
            (hasRetiredQuestion(item) ||
              (object(item) &&
                object(item.message) &&
                removed.has(item.message.conversationId))))
        )
          return [];
        if (
          ["selection", "materialSelection", "material", "location"].includes(
            key,
          ) &&
          target(item)
        )
          return [[key, null]];
        if (
          ["positions", "documents", "drafts", "references"].includes(key) &&
          object(item)
        )
          return [
            [
              key,
              Object.fromEntries(
                Object.entries(item)
                  .filter(
                    ([k, v]) =>
                      !expiredKey(k) &&
                      !(key === "drafts" && hasRetiredQuestion(v)),
                  )
                  .map(([k, v]) => [k, clean(v)]),
              ),
            ],
          ];
        return [[key, clean(item)]];
      }),
    );
  };
  const result = clean(saved) as Saved;
  result.conversations = (result.conversations as Saved[]).filter(
    (c) => !removed.has(c.id),
  );
  result.selection ??= {
    courseId: "calculus",
    kind: "textbooks",
    itemId: "B001",
    version: "example-1",
    pageNumber: 1,
  };
  result.robots = (result.robots as Saved[]).map(retireRobotQuestionCapability);
  return result;
}
