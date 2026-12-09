import json

import pytest
from pydantic import ValidationError

from solvemate_local.models import TurnRequest
from solvemate_local.prompting import compose_prompt, prepare_prompt


def request(**extra):
    return TurnRequest.model_validate(
        {
            "id": "test-turn",
            "conversationId": "test-conversation",
            "userMessageId": "question-1",
            "text": "这里为什么使用指针？",
            "teacher": {"id": "test-bot", "name": "测试机器人", "prompt": "准确解释。"},
            **extra,
        }
    )


def context(page=20, content="int *p = &a;\n*p = 3;"):
    return {
        "title": f"C 语言课本 · 第 {page} 页",
        "content": content,
        "selection": {
            "courseId": "c-language",
            "version": "example-1",
            "kind": "textbooks",
            "itemId": "CB001",
            "chapterIndex": 0,
            "pageNumber": page,
        },
        "quoteKind": "page",
    }


def file_context(pages=(12, 13, 14, 15, 20)):
    return {
        "title": "C 语言课本 · 第 12–15、20 页",
        "content": "",
        "pageNumbers": list(pages),
        "selection": None,
        "material": {
            "materialId": "c-book",
            "contentVersion": "version-1",
            "pageNumber": pages[0],
        },
        "quoteKind": "page",
    }


def test_template_keeps_question_first_and_separates_current_page_and_four_fragments():
    page = context()
    fragments = [context(2 + i, f"补充片段 {i}") for i in range(4)]
    body = request(
        readingContext=page,
        references=fragments,
        history=[{"role": "user", "content": "上一轮问题"}],
    )
    prompt = compose_prompt(body, True)
    assert f"【用户消息】\n{body.text}" in prompt
    assert "本轮关联的阅读内容" in prompt
    assert "关注页码：第 20 页" in prompt
    assert json.dumps(page["content"], ensure_ascii=False) in prompt
    for fragment in fragments:
        assert prompt.count(fragment["content"]) == 1
    assert "上一轮问题" in prompt
    assert "上一轮问题" not in compose_prompt(body, False)
    assert "不照搬本提示词的标题或排列顺序" in prompt


def test_old_requests_and_plain_chat_do_not_invent_a_linked_page():
    body = request(reference=context(2))
    prompt = compose_prompt(body, False)
    assert "本轮关联的阅读内容" not in prompt
    assert "本轮问题引用的课程资料" in prompt
    assert "readingContext" not in body.model_dump()
    with pytest.raises(ValidationError, match="关联内容尚未读取"):
        request(readingContext=context(content=" "))


def test_note_snapshots_use_saved_text_and_revision_without_resolving_a_pdf():
    from solvemate_local.prompting import content_key, prepare_prompt

    note = {
        "title": "指针笔记",
        "content": "发送时保存的正文",
        "selection": None,
        "quoteKind": "selection",
        "note": {"noteId": "note-one", "revision": 1},
    }
    body = request(readingContext=note)
    opened = []
    prompt = prepare_prompt(
        body, {"content": set(), "message": set()}, prepare_reference=opened.append
    )
    assert "本轮讨论的笔记" in prompt.text
    assert note["content"] in prompt.text
    assert not opened
    newer = request(references=[{**note, "note": {**note["note"], "revision": 2}}])
    assert content_key(body.readingContext) != content_key(newer.references[0])
    assert "本轮指定的笔记内容" in compose_prompt(newer, False)
    empty = request(readingContext={**note, "content": ""})
    assert empty.readingContext.note == note["note"]
    assert "指针笔记" in compose_prompt(empty, False)
    with pytest.raises(ValidationError):
        request(references=[{**note, "material": file_context()["material"]}])


def test_selected_pages_send_managed_pdf_once_without_extracted_text():
    from solvemate_local.prompting import prepare_prompt

    body = request(readingContext=file_context())
    body.readingContext.bind_resource("/managed/C language.pdf")
    first = prepare_prompt(body, {"content": set(), "message": set()})
    assert "关注页码：第 12–15、20 页" in first.text
    assert '完整 PDF："/managed/C language.pdf"' in first.text
    assert "可按问题需要读取整份 PDF" in first.text
    assert "原文：" not in first.text
    continued = prepare_prompt(
        body, {"content": set(first.content_keys), "message": set()}
    )
    assert "完整 PDF：" not in continued.text
    assert "完整 PDF 已在本会话提供" in continued.text
    assert not continued.content_keys


def test_mixed_references_prepare_only_files_that_need_delivery():
    from solvemate_local.prompting import prepare_prompt

    a = file_context((3, 4))
    b = file_context((6, 8))
    b["material"]["materialId"] = "b-book"
    b["title"] = "B 课件"
    quote = {**context(2, "A 中的一小段"), "quoteKind": "selection"}
    old = file_context((1,))
    old["material"]["materialId"] = "old-book"
    body = request(
        references=[quote, a, b],
        history=[
            {
                "id": "old-question",
                "role": "user",
                "content": "旧问题",
                "references": [old],
            }
        ],
    )
    opened = []

    def prepare(reference):
        ident = reference.material["materialId"]
        assert ident != "old-book"
        opened.append(ident)
        reference.bind_resource(f"/managed/{ident}.pdf")

    prepared = prepare_prompt(
        body, {"content": set(), "message": {"old-question"}}, prepare_reference=prepare
    )
    assert opened == ["c-book", "b-book"]
    assert "A 中的一小段" in prepared.text
    assert "关注页码：第 3–4 页" in prepared.text
    assert '完整 PDF："/managed/c-book.pdf"' in prepared.text
    assert "关注页码：第 6、8 页" in prepared.text
    assert '完整 PDF："/managed/b-book.pdf"' in prepared.text
    assert "引用用于定位用户讨论的内容" in prepared.text
    assert "本轮关联的阅读内容" not in prepared.text
    assert len(body.references) == 3
    repeat = prepare_prompt(
        body,
        {
            "content": set(prepared.content_keys),
            "message": {"old-question"},
        },
        prepare_reference=prepare,
    )
    assert opened == ["c-book", "b-book"]
    assert not repeat.content_keys


def test_selected_pages_require_ordered_pages_and_matching_return_position():
    with pytest.raises(ValidationError, match="升序"):
        request(readingContext=file_context((15, 12)))
    mismatched = file_context((12, 15))
    mismatched["material"]["pageNumber"] = 15
    with pytest.raises(ValidationError, match="返回位置"):
        request(readingContext=mismatched)


def test_content_identity_ignores_title_and_old_chapter_but_keeps_version_and_body():
    from solvemate_local.models import ReadingReference
    from solvemate_local.prompting import content_key, prepare_prompt

    first = context()
    renamed = {
        **first,
        "title": "renamed",
        "selection": {**first["selection"], "chapterIndex": 9},
    }
    a = ReadingReference.model_validate(first)
    assert content_key(a) == content_key(ReadingReference.model_validate(renamed))
    updated = {**first, "selection": {**first["selection"], "version": "new-version"}}
    assert content_key(a) != content_key(ReadingReference.model_validate(updated))
    body = request(readingContext=first, references=[first, renamed])
    prepared = prepare_prompt(body, {"content": set(), "message": set()})
    assert prepared.text.count("原文：") == 1
    assert len(prepared.content_keys) == 1
    repeat = prepare_prompt(
        body, {"content": set(prepared.content_keys), "message": set()}
    )
    assert "原文：" not in repeat.text
    assert not repeat.content_keys


def research_context():
    return {
        "kind": "question-research",
        "instructions": {
            "id": "question-skill",
            "title": "试题研发",
            "content": "核对答案与解析，不编造依据。",
        },
        "template": {
            "id": "question-template",
            "title": "选择题模板",
            "content": "# 题目\n# 答案与解析",
        },
    }


def test_question_research_keeps_user_text_first_and_preserves_template_and_skill():
    body = request(
        text="生成三道选择题", readingContext=context(), research=research_context()
    )
    prompt = compose_prompt(body, False)
    assert "【用户消息】\n生成三道选择题" in prompt
    assert "核对答案与解析，不编造依据。" in prompt
    assert "# 题目\n# 答案与解析" in prompt
    assert "int *p = &a;" in prompt
    assert "不要求按本模板的章节或顺序" not in prompt
    assert body.teacher.prompt == "准确解释。"
    with pytest.raises(ValidationError):
        request(research={**research_context(), "unrecognized": True})


def test_recreated_session_keeps_history_but_only_current_instructions():
    previous = research_context()
    previous["template"]["content"] = "旧版模板：只生成题干"
    body = request(
        research=research_context(),
        history=[
            {
                "id": "older-question",
                "role": "user",
                "content": "生成一道题",
                "research": previous,
            }
        ],
    )
    assert "旧版模板：只生成题干" not in compose_prompt(body, True)
    assert "生成一道题" in compose_prompt(body, True)
    assert "# 题目\n# 答案与解析" in compose_prompt(body, True)


def test_instruction_delivery_first_unchanged_each_part_and_return_to_a():
    from copy import deepcopy

    from solvemate_local.prompting import prepare_prompt

    task = research_context()
    receipts = {"content": set(), "message": set()}
    first = prepare_prompt(request(research=task), receipts)
    assert set(first.instruction_keys) == {"skill", "template"}
    receipts["instructions"] = first.instruction_keys
    same = prepare_prompt(request(research=task), receipts)
    assert same.instruction_keys == {}
    assert "技能指令：" not in same.text
    assert "技能输出模板：" not in same.text
    changed = deepcopy(task)
    changed["template"]["content"] = "模板 B"
    second = prepare_prompt(request(research=changed), receipts)
    assert set(second.instruction_keys) == {"template"}
    receipts["instructions"].update(second.instruction_keys)
    back = prepare_prompt(request(research=task), receipts)
    assert set(back.instruction_keys) == {"template"}
    assert "# 题目\n# 答案与解析" in back.text
    changed["instructions"]["content"] = "技能 B"
    third = prepare_prompt(request(research=changed), receipts)
    assert set(third.instruction_keys) == {"skill"}
    fresh = prepare_prompt(request(research=task), receipts, fresh=True)
    assert set(fresh.instruction_keys) == {"skill", "template"}


def test_selection_sets_task_scope_and_page_remains_background_after_receipt():
    from solvemate_local.prompting import prepare_prompt

    page = context(content="参数传递；递归；数组。")
    excerpt = {**context(content="形参获得实参值的副本。"), "quoteKind": "selection"}
    body = request(readingContext=page, references=[excerpt])
    fresh = prepare_prompt(body, {"content": set(), "message": set()}, fresh=True)
    assert "引用用于定位用户讨论的内容" in fresh.text
    assert "以用户当前消息为核心" in fresh.text
    assert "不因资料中出现其他内容而自行扩大任务范围" in fresh.text
    assert "本轮关联的阅读内容（补充背景）" in fresh.text
    assert "本轮选段（任务对象" in fresh.text
    assert page["content"] in fresh.text and excerpt["content"] in fresh.text
    continued = prepare_prompt(
        body, {"content": set(fresh.content_keys), "message": set(fresh.message_ids)}
    )
    assert "引用用于定位用户讨论的内容" in continued.text
    assert excerpt["content"] not in continued.text
    assert "原文已在本会话提供" in continued.text


def test_followup_keeps_existing_scope_and_allows_explicit_expansion():
    body = request(text="这次扩大到整页，加入递归。", readingContext=context())
    prompt = compose_prompt(body, False)
    assert f"【用户消息】\n{body.text}" in prompt
    assert "结合上下文准确理解用户意图" in prompt
    assert "以用户当前消息为核心" in prompt
    assert "这次扩大到整页，加入递归。" in prompt


@pytest.mark.parametrize("research", [None, research_context()])
def test_answers_are_self_contained_without_removing_source_identifiers(research):
    from solvemate_local.prompting import prepare_prompt

    page = context(content="C005：int n = 3; int result = add_ten(n);")
    body = request(readingContext=page, research=research)
    first = prepare_prompt(body, {"content": set(), "message": set()})
    continued = prepare_prompt(
        body, {"content": set(first.content_keys), "message": set(first.message_ids)}
    )
    for prompt in (first.text, continued.text):
        assert "不能代替必要的解释" in prompt
        assert "给全必要的条件、代码和数据" not in prompt
        assert "不编造结论、出处或验证结果" in prompt
        assert "表达简洁" in prompt
    assert page["content"] in first.text
    assert not continued.content_keys
    assert "原文已在本会话提供" in continued.text


def test_skill_authoring_passes_draft_as_data_and_trial_uses_it_as_instructions():
    authoring = {
        **research_context(),
        "kind": "skill-authoring",
        "skillId": "user-skill",
        "skillTitle": "",
        "template": {"id": "template", "title": "输出模板", "content": ""},
    }
    with pytest.raises(ValidationError):
        request(research=authoring)
    with pytest.raises(ValidationError):
        request(research={**authoring, "kind": "skill-trial"})
    trial = {
        **research_context(),
        "kind": "skill-trial",
        "skillId": "user-skill",
        "skillTitle": "试用技能",
    }
    prompt = compose_prompt(request(research=trial), False)
    assert "准确解释。" in prompt
    assert "技能指令：" in prompt
    assert "技能输出模板：" in prompt
    assert "solvemate-skill" not in prompt


def test_skill_cancel_is_confirmed_once_and_reselection_resends_both_parts():
    receipts = {"content": [], "message": [], "instructions": {}}
    assert "取消此前" not in prepare_prompt(request(), receipts).text
    first = prepare_prompt(request(research=research_context()), receipts)
    receipts["instructions"] = first.instruction_keys
    without = prepare_prompt(request(), receipts)
    assert "用户已取消此前在 SolveMate 中选择的技能" in without.text
    assert without.instruction_keys == {"skill": "cancelled", "template": "cancelled"}
    # 未收到确认不能消费取消通知；失败重试仍然发送。
    assert (
        prepare_prompt(request(), receipts).instruction_keys == without.instruction_keys
    )
    receipts["instructions"] = without.instruction_keys
    assert "取消此前" not in prepare_prompt(request(), receipts).text
    again = prepare_prompt(request(research=research_context()), receipts)
    assert set(again.instruction_keys) == {"skill", "template"}
    assert "取消此前" not in prepare_prompt(request(), receipts, fresh=True).text


def test_whole_pdf_delivery_is_shared_across_pages_and_quotes():
    first = request(readingContext=file_context((3,)))
    first.readingContext.bind_resource("/managed/whole.pdf")
    prepared = prepare_prompt(first, {"content": set(), "message": set()})
    assert '完整 PDF："/managed/whole.pdf"' in prepared.text
    assert "关注页码：第 3 页" in prepared.text
    later = request(readingContext=file_context((4,)))
    continued = prepare_prompt(
        later, {"content": set(prepared.content_keys), "message": set()}
    )
    assert "完整 PDF 已在本会话提供" in continued.text
    assert "关注页码：第 4 页" in continued.text
    assert len(continued.content_keys) == 1
    assert not continued.content_keys[0].startswith("pdf:")
    assert "可按问题需要读取整份 PDF" in continued.text
    quote = file_context((4,))
    quote.pop("pageNumbers")
    quote.update(content="公式里的一个选段", quoteKind="selection")
    quote_request = request(references=[quote])
    quoted = prepare_prompt(
        quote_request, {"content": set(prepared.content_keys), "message": set()}
    )
    assert "公式里的一个选段" in quoted.text
    assert "完整 PDF 已在本会话提供" in quoted.text
