# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""运行时提示词里的「数据工作空间」附件。

会话选了数据工作空间时，每轮模型调用前作为运行时附件注入（库连接串脱敏）；
没选、切走或解析失败时清掉。附件不经过系统提示词构建器，没有构建器的
成员 agent 也能拿到。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from openjiuwen.core.single_agent.rail.base import AgentCallbackContext
from openjiuwen.harness.prompts.prompt_attachment_manager import PromptAttachmentManager

from dataswarm.knowledge.engine.common import workspace_context
from jiuwenswarm.agents.harness.common.rails import runtime_prompt_rail as runtime_module
from jiuwenswarm.agents.harness.common.rails.runtime_prompt_rail import RuntimePromptRail
from jiuwenswarm.server.runtime.session import session_metadata

SESSION = "workspace-session"
BUSINESS_REF = "mysql://analyst:secret-pass@db.internal:3306/sales"


@pytest.fixture
def selection(tmp_path, monkeypatch):
    """会话 metadata 里选中的工作空间；改这个 dict 就等于用户在界面切换。"""
    state_path = tmp_path / "session.yaml"
    state_path.write_text("model: GLM-5.3\n", encoding="utf-8")
    monkeypatch.setattr(runtime_module, "get_runtime_state_path", lambda session_id: state_path)
    monkeypatch.setattr(RuntimePromptRail, "_configured_model_names", staticmethod(list))

    selected = {"workspace_id": "ws-sales"}
    monkeypatch.setattr(session_metadata, "get_session_metadata", lambda session_id, *a, **k: dict(selected))

    def resolve(workspace_id=None):
        if workspace_id != "ws-sales":
            raise workspace_context.WorkspaceContextError(f"unknown workspace {workspace_id}")
        return SimpleNamespace(
            workspace_id="ws-sales",
            name="销售分析",
            business_db_ref=BUSINESS_REF,
            metadata_db_ref="sqlite:///meta/ws-sales.db",
        )

    monkeypatch.setattr(workspace_context, "resolve", resolve)
    return selected


def _rail(language: str = "cn"):
    manager = PromptAttachmentManager()
    rail = RuntimePromptRail(language=language)
    rail.init(SimpleNamespace(config=SimpleNamespace(model_name="GLM-5.3"), prompt_attachment_manager=manager))
    rail.set_session_id(SESSION)
    return rail, manager


async def _render(rail, manager) -> str:
    ctx = AgentCallbackContext(
        agent=SimpleNamespace(config=SimpleNamespace(model_name="GLM-5.3")),
        session=SimpleNamespace(get_session_id=lambda: SESSION),
    )
    await rail.before_model_call(ctx)
    return manager.render(await manager.collect_for_session(SESSION))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("language", "expected"),
    [("cn", "当前数据工作空间：ws-sales（销售分析）"), ("en", "Current datasource workspace: ws-sales (销售分析)")],
)
async def test_selected_workspace_is_attached_with_masked_refs(selection, language, expected):
    rail, manager = _rail(language)

    rendered = await _render(rail, manager)

    assert expected in rendered
    assert "secret-pass" not in rendered
    assert workspace_context.sanitize_ref(BUSINESS_REF) in rendered


@pytest.mark.asyncio
async def test_switching_away_clears_the_attachment(selection):
    rail, manager = _rail()
    assert "当前数据工作空间" in await _render(rail, manager)

    selection.clear()

    assert "当前数据工作空间" not in await _render(rail, manager)


@pytest.mark.asyncio
async def test_unresolvable_workspace_is_skipped_without_failing_the_turn(selection):
    rail, manager = _rail()
    selection["workspace_id"] = "ws-deleted"

    rendered = await _render(rail, manager)

    assert "当前数据工作空间" not in rendered
    assert "当前模型：GLM-5.3" in rendered
