# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Workspace create/select push ``workspace.changed`` to the host chat session."""

from __future__ import annotations

import io
import json
from types import SimpleNamespace
from urllib.parse import urlparse

import pytest

from dataswarm.knowledge.engine.common import workspace_context
from dataswarm.knowledge.engine.workspace import controller
from dataswarm.knowledge.service import gateway_notify


class FakeHandler:
    def __init__(self, body: object | None = None) -> None:
        raw = b"" if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode("utf-8"))
        self.headers = {"Content-Length": str(len(raw))}
        self.rfile = io.BytesIO(raw)
        self.status: int | None = None
        self.payload: object = None

    def _write_json(self, status: int, payload: object) -> None:
        self.status, self.payload = status, payload


@pytest.fixture
def notices(monkeypatch):
    sent: list[tuple[tuple, dict]] = []

    class InlineThread:
        def __init__(self, *, target, args, kwargs, **_ignored) -> None:
            self.call = (target, args, kwargs)

        def start(self) -> None:
            target, args, kwargs = self.call
            target(*args, **kwargs)

    monkeypatch.setattr(controller, "Thread", InlineThread)
    monkeypatch.setattr(gateway_notify, "notify_workspace_change", lambda *a, **k: sent.append((a, k)) or 1)
    return sent


@pytest.fixture
def workspaces(monkeypatch):
    known = {"bank": SimpleNamespace(workspace_id="bank", name="银行")}

    def resolve(workspace_id=None):
        if workspace_id not in known:
            raise workspace_context.WorkspaceContextError(f"unknown workspace: {workspace_id}")
        return known[workspace_id]

    monkeypatch.setattr(workspace_context, "resolve", resolve)
    return known


def _post(path: str, body: object | None = None) -> FakeHandler:
    handler = FakeHandler(body)
    controller.handle_post(handler, urlparse(path))
    return handler


def test_select_pushes_the_change_to_the_named_session(workspaces, notices):
    handler = _post("/api/dataagent/workspaces/bank/select", {"session_id": "sess-1"})
    assert (handler.status, handler.payload) == (200, {"workspace_id": "bank", "notify_forwarded": True})
    assert notices == [(("sess-1", "bank"), {"action": "select", "name": "银行"})]


def test_select_without_session_only_confirms_the_workspace(workspaces, notices):
    handler = _post("/api/dataagent/workspaces/bank/select", {})
    assert (handler.status, handler.payload) == (200, {"workspace_id": "bank", "notify_forwarded": False})
    assert notices == []


def test_select_rejects_unknown_workspace_and_bad_json(workspaces, notices):
    assert _post("/api/dataagent/workspaces/nope/select", {"session_id": "s"}).status == 404
    assert _post("/api/dataagent/workspaces/bank/select", b"{bad").status == 400
    assert notices == []


def test_create_pushes_the_new_workspace_when_a_session_is_named(monkeypatch, notices):
    created = {"workspace": {"workspace_id": "ws-new", "name": "新空间"}}
    monkeypatch.setattr(controller.service, "create_workspace", lambda body: json.loads(json.dumps(created)))
    handler = _post("/api/dataagent/workspaces", {"name": "新空间", "session_id": "sess-1"})
    assert handler.status == 201
    assert handler.payload == {**created, "notify_forwarded": True}
    assert notices == [(("sess-1", "ws-new"), {"action": "create", "name": "新空间"})]


def test_create_response_is_unchanged_without_a_session(monkeypatch, notices):
    created = {"workspace": {"workspace_id": "ws-new", "name": "新空间"}}
    monkeypatch.setattr(controller.service, "create_workspace", lambda body: dict(created))
    handler = _post("/api/dataagent/workspaces", {"name": "新空间"})
    assert (handler.status, handler.payload) == (201, created)
    assert notices == []
