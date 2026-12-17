# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Push structure-change notices into a chat session through the Gateway.

The Gateway relays ``POST /internal/struct-change/notify`` to the session's
open connections as a ``chat.struct_change`` event. Calls go to the local
Gateway only and carry the per-instance internal token.

The Gateway address comes from the environment: ``GATEWAY_URL`` for the base
URL, otherwise the WebChannel port in ``WEB_PORT`` / ``JIUWENSWARM_WEB_PORT``.
With none of them set no notice is sent.
"""

from __future__ import annotations

import http.client
import json
import logging
import os
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

STRUCT_CHANGE_NOTIFY_PATH = "/internal/struct-change/notify"
WORKSPACE_CHANGE_KIND = "workspace_change"
WORKSPACE_CHANGED_TYPE = "workspace.changed"
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_TIMEOUT_SECONDS = 2.0


def gateway_base_url() -> str:
    """Base URL of the local Gateway WebChannel, or ``""`` when no address is configured."""
    gateway = os.environ.get("GATEWAY_URL", "").strip()
    if gateway:
        return gateway.rstrip("/")
    port = (os.environ.get("WEB_PORT") or os.environ.get("JIUWENSWARM_WEB_PORT") or "").strip()
    return f"http://127.0.0.1:{port}" if port else ""


def _post(path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
    from dataswarm.knowledge.service.internal_auth import get_struct_change_token

    base = gateway_base_url()
    if not base:
        return None
    parsed = urlparse(base)
    if parsed.scheme != "http" or parsed.hostname not in _LOOPBACK_HOSTS:
        logger.warning("[gateway-notify] refused non-loopback Gateway address: %s", base)
        return None
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port or 80, timeout=_TIMEOUT_SECONDS)
    try:
        connection.request(
            "POST",
            path,
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "X-Jiuwen-Struct-Change-Token": get_struct_change_token(),
            },
        )
        response = connection.getresponse()
        body = response.read()
    finally:
        connection.close()
    if not 200 <= response.status < 300:
        logger.info("[gateway-notify] %s rejected: status=%s body=%s", path, response.status, body[:200])
        return None
    try:
        result = json.loads(body or b"{}")
    except ValueError:
        return None
    return result if isinstance(result, dict) else None


def notify_workspace_change(session_id: str, workspace_id: str, *, action: str, name: str = "") -> int | None:
    """Tell a chat session that its current data workspace was created or switched.

    Args:
        session_id: The host session whose UI should react.
        workspace_id: The workspace that is now current.
        action: What happened, for example ``select`` or ``create``.
        name: Display name of the workspace, when known.

    Returns:
        The number of connections that received the event, or ``None`` when the
        notice was not delivered (no Gateway configured, rejected, or unreachable).
    """
    session = str(session_id or "").strip()
    workspace = str(workspace_id or "").strip()
    if not session or not workspace or not str(action or "").strip():
        return None
    payload: dict[str, Any] = {
        "session_id": session,
        "kind": WORKSPACE_CHANGE_KIND,
        "type": WORKSPACE_CHANGED_TYPE,
        "workspace_id": workspace,
        "action": str(action).strip(),
    }
    if name:
        payload["name"] = name
    try:
        result = _post(STRUCT_CHANGE_NOTIFY_PATH, payload)
    except OSError:
        logger.debug("[gateway-notify] Gateway unreachable; workspace change not pushed", exc_info=True)
        return None
    if not result or not result.get("ok"):
        return None
    delivered = result.get("delivered")
    return delivered if isinstance(delivered, int) else 0


__all__ = ["gateway_base_url", "notify_workspace_change"]
