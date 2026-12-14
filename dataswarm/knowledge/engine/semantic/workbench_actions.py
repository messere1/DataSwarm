# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Explicit ontology reads, relationship contracts and physical implementation checks."""

from __future__ import annotations

import json
from typing import Any

from ..common.meta_db import _connect, _fetch_dicts
from ..knowledge import store as knowledge
from . import workbench_store as storage

RELATION_TYPES = {
    "business": {
        "label": "实体业务关系",
        "sources": ["entity"],
        "targets": ["entity"],
        "consumption": "用于语义解释，相连知识会作为相关资料一起提供给分析；字段关联只作核对记录，不自动生成 SQL 关联",
    },
    "measures": {
        "label": "指标度量概念",
        "sources": ["metric"],
        "targets": ["entity", "term"],
        "consumption": "问题提到该知识时，这份已发布指标会进入分析候选；问题明确提到它且它只对应这一个已发布指标时，分析直接采用这个指标的口径",
    },
    "applies": {
        "label": "规则适用于",
        "sources": ["rule"],
        "targets": ["entity", "term", "metric"],
        "consumption": "规则会随它适用的知识一起进入分析准备；不改动规则正文和原有适用范围",
    },
    "explains": {
        "label": "值映射解释实体",
        "sources": ["mapping"],
        "targets": ["entity"],
        "consumption": "作为实体的语义资料一起提供给分析；不改变值映射本身的适用范围",
    },
    "related": {
        "label": "业务相关",
        "sources": [],
        "targets": [],
        "consumption": "用于语义解释，相连知识会作为相关资料一起提供给分析；不影响指标、规则和数据范围",
    },
}


def relation_type(kind: str, start: dict, end: dict) -> dict:
    """Validate both endpoint kinds instead of treating arbitrary lines as equivalent."""
    rule = RELATION_TYPES.get(kind)
    if not rule:
        raise ValueError("请选择有效关系类型")
    if (rule["sources"] and start["kind"] not in rule["sources"]) or (
        rule["targets"] and end["kind"] not in rule["targets"]
    ):
        raise ValueError("关系类型与两端知识类型不匹配")
    return rule


def implementation(value: Any, kind: str, start: dict, end: dict, tables: list[dict]) -> dict:
    """Validate a declared field pairing; configuration does not prove a query join."""
    if not value:
        return {}
    if not isinstance(value, dict) or kind != "business":
        raise ValueError("物理关联仅可配置在实体业务关系上")
    from .workbench import _mapping_valid, _text, compatible

    ends = []
    for item in (start, end):
        shape = item["details"].get("entity") or {}
        mapping = shape.get("mapping") or {}
        if not _mapping_valid(mapping, tables):
            raise ValueError("请先为两端实体配置当前有效的来源表")
        ends.append(mapping)
    pairs = value.get("pairs")
    if not isinstance(pairs, list) or not 1 <= len(pairs) <= 8:
        raise ValueError("请配置 1 到 8 组关联字段")
    columns = [{c["id"]: c for t in tables if t["id"] == m["table_id"] for c in t["columns"]} for m in ends]
    checked, seen = [], set()
    for pair in pairs:
        if not isinstance(pair, dict) or pair.get("left") not in columns[0] or pair.get("right") not in columns[1]:
            raise ValueError("关联字段必须属于对应实体当前来源表")
        left, right = pair["left"], pair["right"]
        if (left, right) in seen:
            raise ValueError("关联字段组不能重复")
        seen.add((left, right))
        types = (columns[0][left]["data_type"], columns[1][right]["data_type"])
        logical = [
            next((k for k in ("number", "datetime", "boolean", "string") if compatible(k, t)), "string") for t in types
        ]
        if logical[0] != logical[1]:
            raise ValueError("关联字段类型不匹配")
        checked.append({"left": left, "right": right})
    return {
        "left": {k: ends[0][k] for k in ("source_id", "table_id", "snapshot_id", "binding_generation")},
        "right": {k: ends[1][k] for k in ("source_id", "table_id", "snapshot_id", "binding_generation")},
        "pairs": checked,
        "evidence": _text(value.get("evidence"), "字段关联依据", 2000),
        "status": "configured",
        "execution": "not_automatically_executable",
    }


def implementation_status(edge: dict, by_id: dict, tables: list[dict]) -> str:
    """Invalidate saved field pairings when either entity mapping changes."""
    declared = edge.get("implementation") or {}
    if not declared:
        return "unconfigured"
    from .workbench import _mapping_valid

    for side, ref in (("left", edge["source"]), ("right", edge["target"])):
        current = by_id.get(ref, {}).get("details", {}).get("entity", {}).get("mapping") or {}
        saved = declared.get(side) or {}
        if not _mapping_valid(saved, tables) or any(
            saved.get(k) != current.get(k) for k in ("source_id", "table_id", "snapshot_id", "binding_generation")
        ):
            return "stale"
    return "configured"


def history(identity: str, catalog: dict) -> dict:
    """Return append-only recorded changes, excluding credentials and actor workflows."""
    if identity and identity not in {n["id"] for n in catalog["items"]}:
        raise ValueError("请选择当前可见知识")
    conn = _connect()
    try:
        condition, args = (
            (" AND asset_id=?", (storage.workspace(), identity)) if identity else ("", (storage.workspace(),))
        )
        if identity.startswith("knowledge:"):
            args = (storage.workspace(), identity.removeprefix("knowledge:"))
        rows = _fetch_dicts(
            conn,
            "SELECT event_id,asset_id,action,payload_json,created_at FROM dw_knowledge_events "
            # Graph projection sync is an internal follow-up of publishing, not a modeling change.
            "WHERE workspace_id=? AND action<>'projection'"
            + condition
            + " ORDER BY created_at DESC,event_id DESC LIMIT 100",
            args,
        )
        items = []
        # Knowledge events carry the bare asset ID; its title names the object even
        # when that version has since left the catalog.
        titles = {asset["asset_id"]: asset["title"] for asset in knowledge.list_assets()}
        for row in rows:
            payload = json.loads(row["payload_json"] or "{}")
            # The workspace-wide list shows each relation change once.
            if not identity and payload.get("endpoint_only"):
                continue
            items.append(
                {
                    "id": row["event_id"],
                    "asset_id": row["asset_id"],
                    "title": titles.get(str(row["asset_id"]).removeprefix("knowledge:"), ""),
                    "action": row["action"],
                    "at": row["created_at"],
                    "revision": payload.get("revision"),
                    "summary": payload.get("summary", ""),
                }
            )
        return {"items": items, "limit": 100}
    finally:
        conn.close()


def preview(identity: str, catalog: dict) -> dict:
    """Explicit bounded preview through the standard authorized read boundary.

    Only non-sensitive mapped columns are selected; no SELECT * or client SQL.
    Reading the workbench alone never calls this function.
    """
    from ..datasource import access
    from ..access.dialect_registry import quote_ident
    from ..access.sql_dialect_ops import bounded_sql

    item = next((n for n in catalog["items"] if n["id"] == identity), None)
    shape = (item or {}).get("details", {}).get("entity") or {}
    mapping = shape.get("mapping") or {}
    if shape.get("mapping_status") != "current":
        raise ValueError("请先保存并核对当前实体的来源映射")
    table = next(t for t in catalog["tables"] if t["id"] == mapping["table_id"])
    chosen = [
        c
        for c in table["columns"]
        if not c["sensitive"] and c["id"] in {p["column_id"] for p in shape["properties"] if p["column_id"]}
    ][:20]
    if not chosen:
        raise ValueError("没有可预览的非敏感已映射字段")
    environment = access.read({"source_id": mapping["source_id"], "operation": "context"})
    dialect = environment.get("sql_dialect")
    if not dialect or not environment.get("capabilities", {}).get("query"):
        raise ValueError("当前来源只提供结构，不支持数据预览")
    columns = ", ".join(quote_ident(dialect, c["name"]) for c in chosen)
    table_sql = ".".join(quote_ident(dialect, p) for p in table["sql_parts"])
    result = access.read(
        {
            "source_id": mapping["source_id"],
            "operation": "query",
            "sql": bounded_sql(f"SELECT {columns} FROM {table_sql}", 10, dialect),
            "limit": 10,
        }
    )
    # Recheck after the read; do not return results from a replaced physical source.
    from . import repository

    current = repository.current_source(mapping["source_id"])
    if (
        not current
        or current["binding_generation"] != mapping["binding_generation"]
        or current["current_snapshot_id"] != mapping["snapshot_id"]
    ):
        raise ValueError("预览期间来源已变化，请刷新后重新读取")
    from . import browser

    _, snapshots, _ = browser._catalog()
    fresh = snapshots.get(mapping["source_id"])
    expected = next((t for t in fresh.tables if t.node_id == table["id"]), None) if fresh else None
    safe = {c.name for c in expected.columns if not c.is_sensitive and c.status == "active"} if expected else set()
    if not {c["name"] for c in chosen} <= safe:
        raise ValueError("预览期间字段访问范围已变化，请刷新后重新读取")
    return {
        "columns": [c["name"] for c in chosen],
        "rows": result.get("rows", [])[:10],
        "data_scope": result.get("data_scope") or {},
        "truncated": result.get("truncated", False),
        "source_id": mapping["source_id"],
        "snapshot_id": mapping["snapshot_id"],
        "limit": 10,
    }


def inspect_usage(body: dict, catalog: dict) -> dict:
    """Run actual context retrieval without executing business SQL or an answer model."""
    from ..analysis import service
    from .workbench import _text

    question = _text(body.get("question"), "验证问题", 2000)
    requested = body.get("source_ids")
    allowed = {s["id"] for s in catalog["sources"]}
    if requested is not None and (not isinstance(requested, list) or not set(requested) <= allowed):
        raise ValueError("数据源不在当前工作空间")
    result = service.build_context(question, source_ids=requested)
    packs = result.get("packs") or {}
    # The term shortcut has no candidate list: its metric is already selected.
    metrics = list(packs.get("metrics_candidates", []))
    chosen = {str(m.get("metric_key")) for m in metrics}
    metrics += [m for m in packs.get("metrics_selected", []) if str(m.get("metric_key")) not in chosen]
    return {
        "question": question,
        "route": result.get("route"),
        "route_reasons": result.get("route_reasons", []),
        "shortcut": result.get("shortcut"),
        "warnings": result.get("warnings", []),
        "terms": packs.get("glossary", []),
        "metrics": metrics,
        "rules": packs.get("knowledge_rules", []),
        "knowledge": packs.get("knowledge_assets", []),
        "entities": (packs.get("ontology_context") or {}).get("entities", []),
        "relations": (packs.get("ontology_context") or {}).get("relations", []),
        "tables": [
            {k: t.get(k) for k in ("table", "source_id", "snapshot_id", "columns")}
            for t in packs.get("schema_tables", [])
        ],
        "executed_sql": False,
        "answer_generated": False,
    }


def record(identity: str, action: str, summary: str, revision: int = 0, *, conn=None, **fields: Any) -> None:
    """Persist a user-visible modeling change without approval/owner semantics.

    ``fields`` are stored with the event; ``endpoint_only`` marks a copy written so
    that one endpoint's own history lists a relation, which the workspace-wide
    history leaves out because the relation already carries the same event.
    """
    knowledge.record_event(
        identity, action, "workbench", {"summary": summary, "revision": revision, **fields}, conn=conn
    )
