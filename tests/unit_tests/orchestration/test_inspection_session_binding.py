# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""巡检批次的会话绑定：治理助手会话、发起会话删除标记，以及落库时保留绑定。"""

from __future__ import annotations

import io
import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from dataswarm.knowledge.engine.access import db_connector as real_dc
from dataswarm.knowledge.engine.governance import inspection_service as svc
from dataswarm.knowledge.engine.governance.http import InspectionHandlerMixin

_DDL = Path(__file__).resolve().parents[3] / "deploy" / "schema" / "ddl"


@pytest.fixture
def meta_ref(monkeypatch, tmp_path) -> str:
    ref = f"sqlite://{(tmp_path / 'meta.db').as_posix()}"
    for table in ("dw_inspection_runs", "dw_inspection_findings"):
        real_dc.execute(ref, (_DDL / f"{table}.ddl.sqlite.sql").read_text(encoding="utf-8"), commit=True)
    monkeypatch.setattr(svc, "dc", real_dc)
    svc._runs_columns_ensured.clear()
    yield ref
    svc._runs_columns_ensured.clear()


def _persist(ref: str, status: str, session_id: str = "s-origin") -> None:
    result = {
        "meta": {
            "run_id": "run-1",
            "db": "sqlite:///biz.db",
            "run_at": "2026-12-14T10:00:00",
            "session_id": session_id,
            "workspace_id": "ws-a",
        },
        "status": status,
    }
    if status != "running":
        result["finished_at"] = "2026-12-14T10:05:00"
    assert svc.persist_run(result, meta_db_ref=ref)["status"] == "ok"


def _run(ref: str) -> dict:
    runs = svc.list_runs(ref, workspace_id="ws-a")
    assert len(runs) == 1
    return runs[0]


def test_final_persist_keeps_assistant_session(meta_ref):
    _persist(meta_ref, "running")
    out = svc.bind_assistant_session(meta_ref, "run-1", "s-gov")
    assert out == {"status": "ok", "run_id": "run-1", "assistant_session_id": "s-gov", "affected_rows": 1}

    _persist(meta_ref, "success")

    run = _run(meta_ref)
    assert run["status"] == "success"
    assert run["assistant_session_id"] == "s-gov"
    assert run["session_id"] == "s-origin"
    assert run["origin_session_deleted_at"] == ""


def test_final_persist_keeps_bound_origin_when_pipeline_has_none(meta_ref):
    _persist(meta_ref, "running", session_id="")
    assert svc.bind_session(meta_ref, "run-1", "s-current")["affected_rows"] == 1

    _persist(meta_ref, "success", session_id="")

    assert _run(meta_ref)["session_id"] == "s-current"


def test_mark_origin_deleted_clears_session_and_survives_final_persist(meta_ref):
    _persist(meta_ref, "running")
    out = svc.mark_origin_session_deleted(meta_ref, "run-1", "s-origin", deleted_at="2026-12-14T11:00:00")
    assert out["affected_rows"] == 1
    assert out["origin_session_deleted_at"] == "2026-12-14T11:00:00"

    _persist(meta_ref, "success")

    run = _run(meta_ref)
    assert run["session_id"] == ""
    assert run["origin_session_deleted_at"] == "2026-12-14T11:00:00"


def test_mark_origin_deleted_ignores_other_session(meta_ref):
    _persist(meta_ref, "success")
    out = svc.mark_origin_session_deleted(meta_ref, "run-1", "s-other")
    assert out["affected_rows"] == 0
    assert out["origin_session_deleted_at"] == ""
    assert _run(meta_ref)["session_id"] == "s-origin"


def test_bind_session_skips_run_with_deleted_origin(meta_ref):
    _persist(meta_ref, "success")
    svc.mark_origin_session_deleted(meta_ref, "run-1", "s-origin")

    out = svc.bind_session(meta_ref, "run-1", "s-current")

    assert out["status"] == "ok"
    assert out["affected_rows"] == 0
    assert _run(meta_ref)["session_id"] == ""


def test_binding_functions_reject_empty_args(meta_ref):
    for fn in (svc.bind_assistant_session, svc.mark_origin_session_deleted):
        assert fn(meta_ref, "", "s")["status"] == "failed"
        assert fn(meta_ref, "run-1", "")["status"] == "failed"


def test_existing_table_gets_binding_columns(monkeypatch, tmp_path):
    """元库里已有的批次表没有绑定列时，首次落库补列。"""
    ref = f"sqlite://{(tmp_path / 'old.db').as_posix()}"
    ddl = (_DDL / "dw_inspection_runs.ddl.sqlite.sql").read_text(encoding="utf-8")
    old_ddl = "\n".join(
        line
        for line in ddl.splitlines()
        if "assistant_session_id" not in line and "origin_session_deleted_at" not in line
    )
    real_dc.execute(ref, old_ddl, commit=True)
    real_dc.execute(ref, (_DDL / "dw_inspection_findings.ddl.sqlite.sql").read_text(encoding="utf-8"), commit=True)
    monkeypatch.setattr(svc, "dc", real_dc)
    svc._runs_columns_ensured.clear()

    _persist(ref, "success")
    assert svc.bind_assistant_session(ref, "run-1", "s-gov")["affected_rows"] == 1
    assert _run(ref)["assistant_session_id"] == "s-gov"
    svc._runs_columns_ensured.clear()


# --------------------------------------------------------------------------
# HTTP 路由
# --------------------------------------------------------------------------
def _post(path: str, body, monkeypatch, *, meta=("sqlite:///meta.db", None)) -> tuple[int, dict]:
    handler = object.__new__(InspectionHandlerMixin)
    raw = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
    handler.headers = {"Content-Length": str(len(raw))}
    handler.rfile = io.BytesIO(raw)
    sent: dict = {}

    def write_json(status, payload):
        sent["status"], sent["payload"] = status, payload

    handler._write_json = write_json
    handler._parse_query = lambda q: {k: v[0] for k, v in parse_qs(q).items()}
    monkeypatch.setattr(InspectionHandlerMixin, "_inspection_meta_ref", staticmethod(lambda ws=None: meta))
    parsed = urlparse(path)
    handler._handle_inspection_api_post(parsed)
    return sent["status"], sent["payload"]


def test_assistant_session_route(monkeypatch):
    calls = []

    def fake_bind(ref, run_id, sid):
        calls.append((ref, run_id, sid))
        return {"status": "ok", "run_id": run_id, "assistant_session_id": sid, "affected_rows": 1}

    monkeypatch.setattr(svc, "bind_assistant_session", fake_bind)
    status, payload = _post(
        "/api/inspection/runs/run-1/assistant-session?workspace_id=ws-a", {"session_id": "s-gov"}, monkeypatch
    )
    assert status == 200
    assert payload == {"run_id": "run-1", "assistant_session_id": "s-gov", "affected_rows": 1}
    assert calls == [("sqlite:///meta.db", "run-1", "s-gov")]


def test_origin_session_deleted_route(monkeypatch):
    monkeypatch.setattr(
        svc,
        "mark_origin_session_deleted",
        lambda ref, run_id, sid: {
            "status": "ok",
            "run_id": run_id,
            "origin_session_deleted_at": "2026-12-14T11:00:00",
            "affected_rows": 1,
        },
    )
    status, payload = _post(
        "/api/inspection/runs/run-1/origin-session-deleted", {"session_id": "s-origin"}, monkeypatch
    )
    assert status == 200
    assert payload["origin_session_deleted_at"] == "2026-12-14T11:00:00"


@pytest.mark.parametrize(
    ("path", "body", "error"),
    [
        ("/api/inspection/runs/run-1/assistant-session", {}, "session_id_required"),
        ("/api/inspection/runs/run-1/assistant-session", b"{", "invalid_json"),
        ("/api/inspection/runs/..%2F/assistant-session", {"session_id": "s"}, "invalid_run_id"),
    ],
)
def test_binding_routes_reject_bad_requests(monkeypatch, path, body, error):
    status, payload = _post(path, body, monkeypatch)
    assert status == 400
    assert payload["error"] == error


def test_binding_route_reports_missing_metadata_db(monkeypatch):
    status, payload = _post(
        "/api/inspection/runs/run-1/assistant-session",
        {"session_id": "s"},
        monkeypatch,
        meta=(None, "metadata_db_not_configured"),
    )
    assert status == 400
    assert payload["error"] == "metadata_db_not_configured"
