# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
from __future__ import annotations

from threading import Thread

from dataswarm.knowledge.engine.common import workspace_context

from .._common import read_body
from . import service

_PREFIX = "/api/dataagent/workspaces"


def _forward_workspace_change(body: dict, workspace_id: str, action: str, name: str = "") -> bool:
    """Push ``workspace.changed`` to the host chat session named in ``body["session_id"]``.

    Delivery runs in the background and never affects the response. Returns
    whether a session was named.
    """
    session_id = str(body.get("session_id") or "").strip()
    if not session_id:
        return False
    from dataswarm.knowledge.service.gateway_notify import notify_workspace_change

    Thread(
        target=notify_workspace_change,
        args=(session_id, workspace_id),
        kwargs={"action": action, "name": name},
        name="workspace-change-notify",
        daemon=True,
    ).start()
    return True


def handle_get(handler, parsed) -> None:
    path = parsed.path.rstrip("/")
    if path == f"{_PREFIX}/sources":
        handler._write_json(200, service.list_business_sources())
        return
    if path == _PREFIX:
        handler._write_json(200, service.list_workspaces())
        return
    handler._write_json(404, {"error": "not_found"})


def handle_post(handler, parsed) -> None:
    try:
        parts = parsed.path.rstrip("/").split("/")
        if len(parts) >= 6 and parts[-1] == "probe":
            handler._write_json(200, service.probe(parts[-2]))
            return
        if len(parts) >= 6 and parts[-1] == "select":
            body = read_body(handler)
            if body is None:
                handler._write_json(400, {"error": "invalid_json"})
                return
            try:
                selected = workspace_context.resolve(parts[-2])
            except workspace_context.WorkspaceContextError:
                handler._write_json(404, {"error": "workspace_not_found"})
                return
            forwarded = _forward_workspace_change(body, selected.workspace_id, "select", selected.name)
            handler._write_json(200, {"workspace_id": selected.workspace_id, "notify_forwarded": forwarded})
            return
        if len(parts) >= 6 and parts[-1] == "delete":
            handler._write_json(200, service.delete_workspace(parts[-2]))
            return
        if len(parts) >= 6 and parts[-1] == "update":
            body = read_body(handler)
            if body is None:
                handler._write_json(400, {"error": "invalid_json"})
                return
            handler._write_json(200, service.update_workspace(parts[-2], body))
            return
        if parsed.path.rstrip("/") == _PREFIX:
            body = read_body(handler)
            if body is None:
                handler._write_json(400, {"error": "invalid_json"})
                return
            created = service.create_workspace(body)
            workspace = created["workspace"]
            if body.get("session_id"):
                created["notify_forwarded"] = _forward_workspace_change(
                    body, workspace["workspace_id"], "create", workspace.get("name") or ""
                )
            handler._write_json(201, created)
            return
    except ValueError as exc:
        handler._write_json(400, {"error": "bad_request", "detail": str(exc)})
        return
    except Exception as exc:
        handler._write_json(500, {"error": "internal_error", "detail": str(exc)})
        return
    handler._write_json(404, {"error": "not_found"})
