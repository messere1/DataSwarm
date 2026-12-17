# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Gateway WebSocket client against a local server speaking the web-channel protocol."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
import pytest_asyncio
from websockets.asyncio.server import serve

from dataswarm.knowledge.service import gateway_client
from dataswarm.knowledge.service.gateway_client import (
    GatewayDisconnectedError,
    GatewayError,
    GatewayTimeoutError,
    GatewayWsClient,
    reconnect_delay,
)


class FakeGateway:
    """Answers requests the way the WebChannel does; behaviour is set per method."""

    def __init__(self) -> None:
        self.connections: list[Any] = []
        self.handshakes: list[tuple[str, dict[str, str]]] = []
        self.requests: list[dict[str, Any]] = []
        self.before_ack: list[dict[str, Any]] = []
        self.handlers: dict[str, Any] = {}
        self.server: Any = None
        self.port = 0

    async def start(self, port: int = 0) -> None:
        self.server = await serve(self._serve, "127.0.0.1", port)
        self.port = self.server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        self.server.close()
        await self.server.wait_closed()

    @property
    def url(self) -> str:
        return f"ws://127.0.0.1:{self.port}/ws"

    async def _serve(self, ws: Any) -> None:
        self.connections.append(ws)
        self.handshakes.append((ws.request.path, dict(ws.request.headers)))
        for frame in self.before_ack:
            await ws.send(json.dumps(frame))
        await ws.send(json.dumps({"type": "event", "event": "connection.ack", "payload": {}}))
        async for raw in ws:
            frame = json.loads(raw)
            self.requests.append(frame)
            handler = self.handlers.get(frame["method"])
            if handler is None:
                await ws.send(
                    json.dumps({"type": "res", "id": frame["id"], "ok": True, "payload": {"echo": frame["params"]}})
                )
            else:
                await handler(ws, frame)


@pytest_asyncio.fixture
async def gateway():
    server = FakeGateway()
    await server.start()
    try:
        yield server
    finally:
        await server.stop()


def _res(frame: dict, payload: dict | None = None, **extra: Any) -> str:
    return json.dumps({"type": "res", "id": frame["id"], "ok": True, "payload": payload or {}, **extra})


def _event(name: str, payload: dict) -> str:
    return json.dumps({"type": "event", "event": name, "payload": payload})


@pytest.mark.asyncio
async def test_connect_waits_for_ack_and_identifies_with_user_id(gateway):
    early: list[dict] = []
    gateway.before_ack.append({"type": "event", "event": "client.declarations", "payload": {}})
    client = GatewayWsClient(gateway.url, user_id="inspector", headers={"Authorization": "Bearer t"})
    client.on("client.declarations", early.append)
    async with client:
        assert client.state == "ready"
        assert await client.request("test.echo", {"a": 1}) == {"echo": {"a": 1}}
    assert client.state == "closed"
    path, headers = gateway.handshakes[0]
    assert path == "/ws?user_id=inspector"
    assert headers["authorization"] == "Bearer t"
    assert len(early) == 1


@pytest.mark.asyncio
async def test_concurrent_requests_are_matched_by_id(gateway):
    async def slow_then_fast(ws, frame):
        delay = frame["params"]["delay"]
        await asyncio.sleep(delay)
        await ws.send(_res(frame, {"delay": delay}))

    async def handle(ws, frame):
        asyncio.get_running_loop().create_task(slow_then_fast(ws, frame))

    gateway.handlers["test.wait"] = handle
    async with GatewayWsClient(gateway.url) as client:
        results = await asyncio.gather(*(client.request("test.wait", {"delay": d}) for d in (0.3, 0.1, 0.2)))
    assert [r["delay"] for r in results] == [0.3, 0.1, 0.2]
    assert len({frame["id"] for frame in gateway.requests}) == 3
    assert len(gateway.connections) == 1


@pytest.mark.asyncio
async def test_rejected_request_raises_gateway_error_with_code(gateway):
    async def reject(ws, frame):
        await ws.send(
            json.dumps(
                {
                    "type": "res",
                    "id": frame["id"],
                    "ok": False,
                    "payload": {},
                    "error": "session not found",
                    "code": "NOT_FOUND",
                }
            )
        )

    gateway.handlers["session.get"] = reject
    async with GatewayWsClient(gateway.url) as client:
        with pytest.raises(GatewayError) as caught:
            await client.request("session.get", {"session_id": "x"})
    assert (str(caught.value), caught.value.code, caught.value.retryable) == ("session not found", "NOT_FOUND", False)


@pytest.mark.asyncio
async def test_unanswered_request_times_out(gateway):
    async def ignore(ws, frame):
        return None

    gateway.handlers["test.silent"] = ignore
    async with GatewayWsClient(gateway.url) as client:
        with pytest.raises(GatewayTimeoutError):
            await client.request("test.silent", timeout=0.2)
        assert await client.request("test.echo") == {"echo": {}}


@pytest.mark.asyncio
async def test_lost_connection_fails_waiting_requests_and_reconnects(gateway, monkeypatch):
    monkeypatch.setattr(gateway_client, "reconnect_delay", lambda attempt: 0.05)

    async def drop(ws, frame):
        await ws.close()

    gateway.handlers["test.drop"] = drop
    async with GatewayWsClient(gateway.url) as client:
        with pytest.raises(GatewayDisconnectedError) as caught:
            await client.request("test.drop")
        assert caught.value.retryable
        assert await client.request("test.echo", {"after": True}) == {"echo": {"after": True}}
        assert client.state == "ready"
    assert len(gateway.connections) == 2


@pytest.mark.asyncio
async def test_client_reconnects_after_gateway_restart(monkeypatch):
    monkeypatch.setattr(gateway_client, "reconnect_delay", lambda attempt: 0.05)
    first = FakeGateway()
    await first.start()
    port = first.port
    client = GatewayWsClient(first.url, connect_timeout=5)
    try:
        await client.connect()
        await first.stop()
        await asyncio.sleep(0.2)
        assert client.state == "reconnecting"
        second = FakeGateway()
        await second.start(port)
        try:
            assert await client.request("test.echo", {"n": 2}) == {"echo": {"n": 2}}
        finally:
            await second.stop()
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_unreachable_gateway_raises_retryable_error():
    client = GatewayWsClient("ws://127.0.0.1:9/ws", connect_timeout=3, reconnect=False)
    with pytest.raises(GatewayDisconnectedError):
        await client.connect()
    assert client.state == "idle"
    await client.close()


@pytest.mark.asyncio
async def test_run_chat_collects_only_its_own_session(gateway):
    async def chat_send(ws, frame):
        sid = frame["params"]["session_id"]
        await ws.send(_res(frame, {"accepted": True}))
        await ws.send(_event("chat.delta", {"session_id": "other", "content": "x"}))
        await ws.send(_event("chat.final", {"session_id": "other", "content": "not mine"}))
        for part in ("你", "好"):
            await ws.send(_event("chat.delta", {"session_id": sid, "content": part}))
        await ws.send(_event("chat.final", {"session_id": sid, "content": "你好"}))

    async def create(ws, frame):
        await ws.send(_res(frame, {"session_id": "sess-1"}))

    gateway.handlers.update({"chat.send": chat_send, "session.create": create})
    async with GatewayWsClient(gateway.url) as client:
        sid = await client.create_session()
        outcome = await client.run_chat(sid, "巡检", workspace_id="bank", timeout=5)
    assert (outcome.status, outcome.content, outcome.deltas) == ("final", "你好", 2)
    assert outcome.events == ["chat.delta", "chat.delta", "chat.final"]
    sent = gateway.requests[-1]["params"]
    assert sent == {"session_id": "sess-1", "content": "巡检", "mode": "agent", "workspace_id": "bank"}


@pytest.mark.asyncio
async def test_run_chat_reports_agent_error_and_timeout(gateway):
    async def failing(ws, frame):
        await ws.send(_res(frame, {"accepted": True}))
        await ws.send(_event("chat.error", {"session_id": frame["params"]["session_id"], "error": "model down"}))

    gateway.handlers["chat.send"] = failing
    async with GatewayWsClient(gateway.url) as client:
        failed = await client.run_chat("s1", "hi", timeout=5)
        gateway.handlers.pop("chat.send")
        silent = await client.run_chat("s2", "hi", timeout=0.3)
    assert (failed.status, failed.error) == ("error", {"session_id": "s1", "error": "model down"})
    assert (silent.status, silent.final, silent.error) == ("timeout", None, None)


@pytest.mark.asyncio
async def test_run_chat_fails_fast_when_the_connection_drops(gateway, monkeypatch):
    monkeypatch.setattr(gateway_client, "reconnect_delay", lambda attempt: 5)

    async def accept_then_drop(ws, frame):
        await ws.send(_res(frame, {"accepted": True}))
        await asyncio.sleep(0.1)
        await ws.close()

    gateway.handlers["chat.send"] = accept_then_drop
    async with GatewayWsClient(gateway.url) as client:
        with pytest.raises(GatewayDisconnectedError):
            await client.run_chat("s1", "hi", timeout=10)


@pytest.mark.asyncio
async def test_closed_client_refuses_new_requests(gateway):
    client = GatewayWsClient(gateway.url)
    await client.connect()
    await client.close()
    with pytest.raises(GatewayError) as caught:
        await client.request("test.echo")
    assert caught.value.code == "CLOSED"


def test_from_environment_uses_the_local_gateway(monkeypatch):
    monkeypatch.delenv("GATEWAY_URL", raising=False)
    monkeypatch.delenv("JIUWENSWARM_GATEWAY_WS_PATH", raising=False)
    monkeypatch.setenv("WEB_PORT", "30000")
    monkeypatch.setenv("JIUWENSWARM_GATEWAY_AUTHORIZATION", "Bearer abc")
    client = GatewayWsClient.from_environment(user_id="inspector")
    assert client._url == "ws://127.0.0.1:30000/ws?user_id=inspector"
    assert client._headers == {"Authorization": "Bearer abc"}
    for key in ("WEB_PORT", "JIUWENSWARM_WEB_PORT"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(GatewayError) as caught:
        GatewayWsClient.from_environment()
    assert caught.value.code == "NOT_CONFIGURED"


def test_invalid_url_is_rejected():
    with pytest.raises(ValueError, match="ws://"):
        GatewayWsClient("http://127.0.0.1:30000/ws")


def test_reconnect_backoff_matches_the_host_client():
    assert [reconnect_delay(n) for n in range(1, 8)] == [1, 2, 4, 8, 16, 2, 2]
