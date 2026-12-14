# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Business ontology editing over existing term, metric and knowledge authorities."""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any
import uuid

from ..common.meta_db import _connect, _fetch_one_dict, _is_sqlite_conn
from ..glossary import db as terms
from ..knowledge import store as knowledge
from . import browser, workbench_store as storage
from . import workbench_actions as actions

LABELS = {
    "entity": "实体",
    "term": "术语",
    "metric": "指标",
    "rule": "规则",
    "mapping": "值映射",
    "example": "分析示例",
}


def _text(value: object, name: str, maximum: int = 4000, *, required: bool = True) -> str:
    if not isinstance(value, str) or len(value.strip()) > maximum or required and not value.strip():
        raise ValueError(f"{name}需要填写有效文本（最多 {maximum} 字）")
    return value.strip()


def _ids(value: object) -> list[str]:
    if not isinstance(value, list) or len(value) > 2000 or any(not isinstance(v, str) or not v for v in value):
        raise ValueError("请选择有效知识引用，最多 2000 项")
    return list(dict.fromkeys(value))


def _key(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _physical(sources: dict, snapshots: dict) -> list[dict]:
    return [
        {
            "id": table.node_id,
            "name": table.fqn,
            "label": table.comment or table.name,
            "source_id": sid,
            "source_name": sources[sid].get("name") or sid,
            "snapshot_id": snap.snapshot_id,
            "binding_generation": sources[sid].get("binding_generation", 1),
            "sql_parts": [table.database, table.name] if table.database else [table.name],
            "columns": [
                {
                    "id": c.node_id,
                    "name": c.name,
                    "label": c.comment or c.name,
                    "data_type": c.data_type,
                    "sensitive": c.is_sensitive,
                }
                for c in table.columns
                if c.status == "active"
            ],
        }
        for sid, snap in snapshots.items()
        for table in snap.tables
        if table.status == "active"
    ]


def _mapping_valid(mapping: dict, tables: list[dict]) -> bool:
    return any(
        all(mapping.get(k) == table[k] for k in ("source_id", "table_id", "snapshot_id", "binding_generation"))
        for table in ({**t, "table_id": t["id"]} for t in tables)
    )


_LOGICAL_TYPES = ("datetime", "number", "boolean")


def _table_entity(item: dict, tables: list[dict]) -> dict | None:
    """Derive the entity structure of a term bound to a whole table and to no column.

    Such a term names the business object that the table holds. The structure is read from
    the current snapshot each time and is not saved; saving it in the workbench adopts it.

    Args:
        item: A knowledge item whose ``details.scope`` holds its physical bindings.
        tables: Physical tables of the current snapshots, as returned by ``_physical``.

    Returns:
        The derived structure, or None when the term is not bound to a current table as a whole.
    """
    scope = item["details"].get("scope") or {}
    if scope.get("column_ids") or not scope.get("table_ids"):
        return None
    table = next((entry for entry in tables if entry["id"] in scope["table_ids"]), None)
    if table is None:
        return None
    properties = []
    for column in table["columns"]:
        physical = str(column.get("data_type") or "")
        data_type = (
            next((kind for kind in _LOGICAL_TYPES if compatible(kind, physical)), "string") if physical else "string"
        )
        comment = str(column.get("label") or "")
        properties.append(
            {
                "id": "prop_" + hashlib.sha1(column["id"].encode("utf-8")).hexdigest()[:16],
                "name": column["name"],
                "definition": comment if comment and comment != column["name"] else "",
                "data_type": data_type,
                "role": "",
                "column_id": column["id"],
            }
        )
    return {
        "id": item["id"],
        "revision": 0,
        "derived": True,
        "properties": properties,
        "mapping": {
            "source_id": table["source_id"],
            "table_id": table["id"],
            "snapshot_id": table["snapshot_id"],
            "binding_generation": table["binding_generation"],
        },
        "mapping_status": "current",
    }


def read() -> dict:
    """Read the workspace's business catalog, typed structures and saved views.

    No business SQL, model invocation or external graph is required. Physical
    metadata stays separate so the graph cannot confuse a table with an entity.
    """
    sources, snapshots, warnings = browser._catalog()
    items, inferred = browser._graph(sources, snapshots, storage.workspace())
    tables = _physical(sources, snapshots)
    shapes = {row["id"]: row for row in storage.records("entity")}
    physical_sources = {n["id"]: n["details"].get("source_id") for n in items if n["kind"] in {"table", "column"}}
    items = [n for n in items if n["kind"] in LABELS]
    by_id = {n["id"]: n for n in items}
    for item in items:
        item["details"].setdefault("status", "published")
        if item["kind"] == "term":
            term = terms.get_term(item["id"].removeprefix("term:"))
            item["details"]["scope"] = (term or {}).get("scope") or {}
            item["details"]["fingerprint"] = (term or {}).get("fingerprint") or ""
        elif item["kind"] == "metric":
            item["details"]["scope"] = {
                "source_ids": sorted(
                    {
                        physical_sources[e["target"]]
                        for e in inferred
                        if e["source"] == item["id"] and physical_sources.get(e["target"])
                    }
                )
            }
        if item["id"] in shapes:
            item["kind"] = "entity"
            shape = shapes[item["id"]]
            shape["mapping_status"] = (
                "current"
                if _mapping_valid(shape.get("mapping") or {}, tables)
                else "unbound"
                if not shape.get("mapping")
                else "stale"
            )
            item["details"]["entity"] = shape
        elif item["kind"] == "term" and (derived := _table_entity(item, tables)):
            # A term bound to a whole table and to no column is that table's business object.
            item["kind"] = "entity"
            item["details"]["entity"] = derived
        item["kind_label"] = LABELS[item["kind"]]
    # Candidates remain editable and explicit; only published authority is used by analysis.
    assets = knowledge.list_assets()
    for asset in assets:
        identity = "knowledge:" + asset["asset_id"]
        if identity in by_id:
            by_id[identity]["details"].update(_asset_details(asset))
        elif asset["asset_type"] in {"rule", "mapping", "example"} and asset["status"] in {
            "candidate",
            "approved",
            "outdated",
        }:
            scope = asset.get("scope") or {}
            if scope.get("source_ids") and not set(scope["source_ids"]).intersection(sources):
                continue
            item = browser._node(
                identity, asset["asset_type"], asset["title"], asset["content"], **_asset_details(asset)
            )
            item["kind_label"] = LABELS[item["kind"]]
            items.append(item)
            by_id[identity] = item
    # Saved references follow the currently published revision of their lineage,
    # never an unpublished draft. Old audit rows stay immutable.
    published_lineages = {
        a.get("lineage_id") or a["asset_id"]: "knowledge:" + a["asset_id"]
        for a in assets
        if a["status"] == "published" and "knowledge:" + a["asset_id"] in by_id
    }
    aliases = {
        "knowledge:" + a["asset_id"]: published_lineages.get(
            a.get("lineage_id") or a["asset_id"], "knowledge:" + a["asset_id"]
        )
        for a in assets
        if a["status"] in {"retired", "outdated"}
    }
    edges = [
        # Derived from a knowledge definition or metric binding; maintained there.
        {**edge, "editable": False, "consumption": "由所属知识的定义（适用范围、指标绑定）产生，随定义维护，在这里只读"}
        for edge in inferred
        if edge["source"] in by_id and edge["target"] in by_id
    ]
    # Display existing physical knowledge/metric links through explicitly modeled
    # entities. This is an explanation projection, never a new executable join.
    for entity in items:
        shape = entity["details"].get("entity") or {}
        if shape.get("mapping_status") != "current":
            continue
        refs = {shape["mapping"]["table_id"], *(p["column_id"] for p in shape["properties"] if p["column_id"])}
        for inferred_edge in inferred:
            if inferred_edge["target"] not in refs or inferred_edge["source"] not in by_id:
                continue
            if inferred_edge["source"] == entity["id"]:
                continue
            edge_id = f"{inferred_edge['source']}|physical_context|{entity['id']}"
            if not any(e["id"] == edge_id for e in edges):
                edges.append(
                    {
                        "id": edge_id,
                        "source": inferred_edge["source"],
                        "target": entity["id"],
                        "label": "关联实体数据",
                        "basis": inferred_edge["basis"],
                        "editable": False,
                        "consumption": "来自已有物理绑定与实体映射的解释性关联，不生成 SQL join",
                    }
                )
    for edge in storage.records("relation"):
        edge = {
            **edge,
            "source": aliases.get(edge["source"], edge["source"]),
            "target": aliases.get(edge["target"], edge["target"]),
        }
        if edge["source"] in by_id and edge["target"] in by_id:
            edges.append(
                {
                    **edge,
                    "editable": True,
                    "basis": edge["evidence"],
                    "implementation_status": actions.implementation_status(edge, by_id, tables),
                    "consumption": actions.RELATION_TYPES.get(
                        str(edge.get("relation_type") or "related"), actions.RELATION_TYPES["related"]
                    )["consumption"],
                }
            )
    visible = set(by_id)
    views = [
        {
            **view,
            "members": list(dict.fromkeys(aliases.get(i, i) for i in view["members"] if aliases.get(i, i) in visible)),
            "positions": {
                aliases.get(i, i): p for i, p in view.get("positions", {}).items() if aliases.get(i, i) in visible
            },
            "unavailable_count": sum(aliases.get(i, i) not in visible for i in view["members"]),
        }
        for view in storage.records("view")
    ]
    return browser.sanitize(
        {
            "items": items,
            "edges": edges,
            "tables": tables,
            "views": views,
            "sources": [{"id": sid, "name": row.get("name") or sid} for sid, row in sources.items()],
            "warnings": warnings,
            "workspace_id": storage.workspace(),
            "relation_types": actions.RELATION_TYPES,
        }
    )


def _asset_details(asset: dict) -> dict:
    source = asset.get("source") or {}
    return {k: asset.get(k) for k in ("asset_id", "revision", "status", "scope", "payload", "updated_at")} | {
        "source": {
            k: source[k] for k in ("origin", "evidence_quote", "evidence_id", "note", "document_id") if k in source
        }
    }


def _entity(body: dict, catalog: dict) -> dict:
    identity = str(body.get("id") or "")
    item = next((n for n in catalog["items"] if n["id"] == identity), None)
    if not item or item["kind"] not in {"term", "entity"}:
        raise ValueError("请选择已有实体或术语补充结构")
    incoming = body.get("properties", [])
    if not isinstance(incoming, list) or len(incoming) > 200:
        raise ValueError("实体最多配置 200 个属性")
    props, seen, prop_ids = [], set(), set()
    for p in incoming:
        if not isinstance(p, dict):
            raise ValueError("属性必须是对象")
        name = _text(p.get("name"), "属性名称", 200)
        normalized = terms.normalize_alias(name)
        if normalized in seen:
            raise ValueError("实体内属性名称不能重复")
        seen.add(normalized)
        pid = _text(p.get("id") or f"prop_{uuid.uuid4().hex[:16]}", "属性身份", 80)
        if pid in prop_ids:
            raise ValueError("属性身份不能重复")
        prop_ids.add(pid)
        dtype = p.get("data_type", "string")
        if dtype not in {"string", "number", "datetime", "boolean"}:
            raise ValueError("不支持的属性类型")
        role = p.get("role", "")
        if role not in {"", "identifier", "dimension", "time"}:
            raise ValueError("不支持的属性角色")
        props.append(
            {
                "id": pid,
                "name": name,
                "definition": _text(p.get("definition", ""), "属性说明", required=False),
                "data_type": dtype,
                "role": role,
                "column_id": str(p.get("column_id") or ""),
            }
        )
    mapping = body.get("mapping") or {}
    if not isinstance(mapping, dict):
        raise ValueError("映射必须是对象")
    if mapping:
        if not _mapping_valid(mapping, catalog["tables"]):
            raise ValueError("来源、代际或结构快照已变化，请重新选择来源表")
        table = next(t for t in catalog["tables"] if t["id"] == mapping["table_id"])
        cols = {c["id"]: c for c in table["columns"]}
        identity_column = mapping.get("identity_column_id")
        if identity_column not in cols:
            raise ValueError("请选择当前表的标识列")
        for prop in props:
            ref = prop["column_id"]
            if ref and ref not in cols:
                raise ValueError("属性引用的列不属于当前来源表")
            if ref and not compatible(prop["data_type"], cols[ref]["data_type"]):
                raise ValueError(f"{prop['name']}的属性类型与列类型不匹配")
        mapping = {k: mapping[k] for k in ("source_id", "table_id", "snapshot_id", "binding_generation")}
        mapping.update(
            identity_column_id=identity_column,
            grain=_text(body["mapping"].get("grain"), "行粒度", 500),
            evidence=_text(body["mapping"].get("evidence"), "映射依据", 2000),
        )
    elif any(p["column_id"] for p in props):
        raise ValueError("设置属性列之前请先选择来源表")
    model = {"properties": props, "mapping": mapping}
    # The model and the term's physical scope must move atomically.
    storage.ensure()
    conn = _connect()
    try:
        if mapping:
            suffix = "" if _is_sqlite_conn(conn) else " FOR UPDATE"
            if _is_sqlite_conn(conn):
                conn.execute("BEGIN IMMEDIATE")
            source = _fetch_one_dict(
                conn,
                "SELECT binding_generation,current_snapshot_id,enabled FROM dw_datasources "
                "WHERE workspace_id=? AND source_id=?" + suffix,
                (storage.workspace(), mapping["source_id"]),
            )
            if (
                not source
                or not source["enabled"]
                or source["binding_generation"] != mapping["binding_generation"]
                or source["current_snapshot_id"] != mapping["snapshot_id"]
            ):
                raise ValueError("来源在保存期间发生变化，请刷新后重新绑定")
        saved = storage.save("entity", identity, model, body.get("revision", 0), conn=conn)
        if mapping or item["details"].get("entity", {}).get("mapping"):
            term_id = identity.removeprefix("term:")
            scope = dict(item["details"].get("scope") or {})
            scope.update(
                source_ids=[mapping["source_id"]] if mapping else [],
                table_ids=[mapping["table_id"]] if mapping else [],
                column_ids=list(dict.fromkeys(p["column_id"] for p in props if p["column_id"])),
            )
            scope.pop("physical_associations", None)
            terms.update_term_scope(term_id, scope, union=False, conn=conn)
        actions.record(identity, "entity_save", "保存实体属性与表列映射", saved["revision"], conn=conn)
        conn.commit()
        return saved
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def compatible(logical: str, physical: str) -> bool:
    """Compare logical types to common connector SQL types without coercion."""
    dtype = str(physical or "").lower()
    if not dtype:
        return True  # Unknown metadata is not a proven mismatch.
    if any(t in dtype for t in ("bool", "bit")):
        return logical == "boolean"
    if any(t in dtype for t in ("date", "time")):
        return logical == "datetime"
    if any(t in dtype for t in ("int", "decimal", "numeric", "float", "double", "real", "number")):
        return logical == "number"
    return logical == "string"


def mutate(body: dict) -> dict:
    """Apply an explicit workbench action using existing publication boundaries."""
    action = body.get("action")
    catalog = read()
    by_id = {n["id"]: n for n in catalog["items"]}
    if action in {"remove-relation", "remove-view"}:
        kind = "relation" if action == "remove-relation" else "view"
        identity = str(body.get("id") or "")
        choices = catalog["edges"] if kind == "relation" else catalog["views"]
        if not any(row["id"] == identity and (kind != "relation" or row.get("editable")) for row in choices):
            raise ValueError("仅可移除当前工作空间的领域视图或手动关系")
        revision = body.get("revision")
        if isinstance(revision, bool) or not isinstance(revision, int):
            raise ValueError("请选择有效视图或手动关系及修订号")
        return storage.remove(kind, identity, revision)
    if action == "history":
        return actions.history(str(body.get("id") or ""), catalog)
    if action == "preview":
        return actions.preview(str(body.get("id") or ""), catalog)
    if action == "inspect-usage":
        return actions.inspect_usage(body, catalog)
    if action == "save-entity":
        return _entity(body, catalog)
    if action == "save-view":
        members = _ids(body.get("members"))
        if not members or not set(members) <= by_id.keys():
            raise ValueError("请选择当前工作空间可见的知识")
        name = _text(body.get("name"), "视图名称", 200)
        identity = str(body.get("id") or "view_" + _key(terms.normalize_alias(name)))
        # Compare against every other view: a new view shares the name-derived ID with
        # an existing one, so an ID-based comparison would miss the plain duplicate.
        if any(
            v["id"] != body.get("id") and terms.normalize_alias(v["name"]) == terms.normalize_alias(name)
            for v in catalog["views"]
        ):
            raise ValueError("已有同名领域视图")
        positions = body.get("positions", {})
        if not isinstance(positions, dict) or any(
            k not in members
            or not isinstance(p, dict)
            or any(
                isinstance(p.get(a), bool)
                or not isinstance(p.get(a), (int, float))
                or not math.isfinite(p[a])
                or abs(p[a]) > 100000
                for a in ("x", "y")
            )
            for k, p in positions.items()
        ):
            raise ValueError("视图布局不是有效坐标")
        conn = _connect()
        try:
            saved = storage.save(
                "view",
                identity,
                {"name": name, "members": members, "positions": positions},
                body.get("revision", 0),
                conn=conn,
            )
            actions.record(identity, "view_save", f"保存领域视图：{name}", saved["revision"], conn=conn)
            conn.commit()
            return saved
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    if action == "save-relation":
        start, end = str(body.get("source") or ""), str(body.get("target") or "")
        if start == end or start not in by_id or end not in by_id:
            raise ValueError("请选择两端不同的已有知识")
        label = _text(body.get("label"), "关系名称", 120)
        relation_kind = body.get("relation_type", "related")
        actions.relation_type(relation_kind, by_id[start], by_id[end])
        physical = actions.implementation(
            body.get("implementation"), relation_kind, by_id[start], by_id[end], catalog["tables"]
        )
        cardinality = body.get("cardinality", "")
        if cardinality not in {"", "1:1", "1:N", "N:1", "N:N"}:
            raise ValueError("请选择有效基数")
        identity = str(body.get("id") or "relation_" + _key("|".join((start, terms.normalize_alias(label), end))))
        if body.get("id") and not any(e["id"] == identity and e.get("editable") for e in catalog["edges"]):
            raise ValueError("请选择已有手动关系进行编辑")
        # Same as views: a new relation's ID derives from both ends and the label.
        if any(
            e["id"] != body.get("id")
            and e["source"] == start
            and e["target"] == end
            and terms.normalize_alias(e["label"]) == terms.normalize_alias(label)
            for e in catalog["edges"]
        ):
            raise ValueError("已有相同关系，请编辑原关系")
        relation_body = {
            "source": start,
            "target": end,
            "label": label,
            "evidence": _text(body.get("evidence"), "关系依据", 2000),
            "cardinality": cardinality,
            "usage": "semantic_navigation",
            "relation_type": relation_kind,
            "implementation": physical,
        }
        conn = _connect()
        try:
            # Pairings pin both entities. A concurrent source or entity mapping
            # change is rejected before committing the line and its history.
            if physical:
                if _is_sqlite_conn(conn):
                    conn.execute("BEGIN IMMEDIATE")
                suffix = "" if _is_sqlite_conn(conn) else " FOR UPDATE"
                for sid in sorted({physical[side]["source_id"] for side in ("left", "right")}):
                    source_row = _fetch_one_dict(
                        conn,
                        "SELECT binding_generation,current_snapshot_id,enabled FROM dw_datasources "
                        "WHERE workspace_id=? AND source_id=?" + suffix,
                        (storage.workspace(), sid),
                    )
                    pinned = [physical[side] for side in ("left", "right") if physical[side]["source_id"] == sid]
                    if (
                        not source_row
                        or not source_row["enabled"]
                        or any(
                            source_row["binding_generation"] != p["binding_generation"]
                            or source_row["current_snapshot_id"] != p["snapshot_id"]
                            for p in pinned
                        )
                    ):
                        raise ValueError("关系来源在保存期间变化，请重新配置")
                for ref in sorted((start, end)):
                    row = _fetch_one_dict(
                        conn,
                        "SELECT revision FROM dw_ontology_workbench WHERE workspace_id=? AND record_kind='entity' AND record_id=?"
                        + suffix,
                        (storage.workspace(), ref),
                    )
                    if not row or row["revision"] != by_id[ref]["details"]["entity"]["revision"]:
                        raise storage.RevisionConflict("实体映射在保存期间变化，请重新配置关系")
            saved = storage.save("relation", identity, relation_body, body.get("revision", 0), conn=conn)
            actions.record(
                identity,
                "relation_save",
                f"{by_id[start]['label']} → {label} → {by_id[end]['label']}",
                saved["revision"],
                conn=conn,
            )
            for ref in (start, end):
                actions.record(
                    ref, "relation_save", f"更新关系：{label}", saved["revision"], conn=conn, endpoint_only=True
                )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return saved
    if action == "create-knowledge":
        kind = str(body.get("kind") or "")
        name = _text(body.get("name"), "名称", 200)
        definition = _text(body.get("definition"), "业务定义")
        if any(terms.normalize_alias(n["label"]) == terms.normalize_alias(name) for n in catalog["items"]):
            raise ValueError("已有同名知识，请复用现有定义；术语可直接补充实体结构")
        if kind in {"entity", "term"}:
            storage.ensure()
            conn = _connect()
            try:
                term = terms.create_term(
                    {"name": name, "definition": definition, "synonyms": body.get("synonyms", [])}, conn=conn
                )
                identity = "term:" + term["term_id"]
                if kind == "entity":
                    storage.save("entity", identity, {"properties": [], "mapping": {}}, 0, conn=conn)
                conn.commit()
                actions.record(
                    identity, "entity_create" if kind == "entity" else "term_create", f"新建{LABELS[kind]}：{name}"
                )
                return {"id": identity}
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
        if kind not in {"rule", "mapping", "example"}:
            raise ValueError("指标请通过已有指标编辑器新建")
        scope, payload = _knowledge_input(kind, body, catalog)
        asset = knowledge.create_candidate(
            {
                "asset_type": kind,
                "title": name,
                "content": definition,
                "scope": scope,
                "payload": payload,
                "source": {"origin": "manual", "note": _text(body.get("evidence"), "来源依据")},
            }
        )
        return {"id": "knowledge:" + asset["asset_id"]}
    identity = str(body.get("id") or "")
    item = by_id.get(identity)
    if not item:
        raise ValueError("知识不在当前工作空间中或已失效")
    if action == "save-definition":
        if item["kind"] in {"entity", "term"}:
            term = terms.get_term(identity.removeprefix("term:")) or {}
            if body.get("fingerprint") != term.get("fingerprint"):
                raise storage.RevisionConflict("定义已变化，请刷新后重新编辑")
            updated_term = terms.update_term(
                identity.removeprefix("term:"),
                {
                    "name": _text(body.get("name"), "名称", 200),
                    "definition": _text(body.get("definition"), "业务定义"),
                    "synonyms": body.get("synonyms", []),
                },
                expected_fingerprint=body.get("fingerprint"),
            )
            actions.record(identity, "definition_save", "更新规范名称、定义和别名")
            return {"id": identity, "term": updated_term}
        if item["kind"] in {"rule", "mapping", "example"}:
            asset_id = identity.removeprefix("knowledge:")
            if item["details"].get("status") in {"published", "outdated"}:
                raise ValueError("已启用知识请先创建修订，不可原地改写")
            updates = {"title": body.get("name"), "content": body.get("definition")}
            if (item["details"].get("source") or {}).get("origin") == "manual" and "evidence" in body:
                updates["source"] = {"note": _text(body["evidence"], "来源依据")}
            if "scope" in body or "payload" in body:
                updates["scope"], updates["payload"] = _knowledge_input(item["kind"], body, catalog)
            for key in ("scope", "payload"):
                if key in body and key not in updates:
                    updates[key] = body[key]
            updated = knowledge.update_candidate(
                asset_id,
                updates,
                expected_revision=body.get("revision"),
            )
            if updated is None:
                raise storage.RevisionConflict("知识已变化，请刷新后重新编辑")
            return {"id": identity, "asset": updated}
    if action == "revise-knowledge" and identity.startswith("knowledge:"):
        return {"id": "knowledge:" + knowledge.clone_candidate(identity.removeprefix("knowledge:"))["asset_id"]}
    if action == "enable-knowledge" and identity.startswith("knowledge:"):
        knowledge.transition(identity.removeprefix("knowledge:"), "publish")
        return {"id": identity}
    raise ValueError("不支持的建模操作")


def _knowledge_input(kind: str, body: dict, catalog: dict) -> tuple[dict, dict]:
    """Validate structured applicability and targets before persisting a user's edit."""
    from ..knowledge.payload import validate

    scope = knowledge.validate_scope(body.get("scope") or {})
    payload = validate(kind, body.get("payload") or {})
    items = {n["id"] for n in catalog["items"]}
    for prefix, key in (("term:", "term_ids"), ("metric:", "metric_keys")):
        if any(prefix + ref not in items for ref in scope.get(key) or []):
            raise ValueError("适用知识已失效或不属于当前工作空间")
    columns = {c["id"]: t for t in catalog["tables"] for c in t["columns"]}
    if any(ref not in columns for ref in scope.get("column_ids") or []):
        raise ValueError("知识字段不属于当前可用快照")
    refs = payload.get("field_refs") or ([payload["field"]] if payload.get("field") else [])
    if any(ref not in columns for ref in refs):
        raise ValueError("结构化内容引用了失效字段，请重新选择当前字段")
    if refs:
        scope["column_ids"] = list(dict.fromkeys(refs))
        scope["source_ids"] = sorted({columns[ref]["source_id"] for ref in refs})
    return scope, payload


def attach_context(result: dict, source_ids: list[str] | None = None) -> None:
    """Attach bounded semantic context; saved views never participate in retrieval.

    Already recalled concepts, metrics and knowledge seed discovery. Mapped fields must belong to an
    authorized current source/snapshot. Navigation edges never become joins.
    """
    packs = result.get("packs") or {}
    packs.pop("ontology_context", None)
    anchors = {"term:" + t["term_id"] for t in packs.get("glossary", [])}
    anchors.update("metric:" + m["metric_key"] for m in packs.get("metrics_candidates", []))
    anchors.update(
        "knowledge:" + k["asset_id"] for key in ("knowledge_rules", "knowledge_assets") for k in packs.get(key, [])
    )
    if not anchors:
        return
    if not storage.records("entity") and not storage.records("relation"):
        return
    catalog = read()
    allowed = set(source_ids) if source_ids is not None else {s["id"] for s in catalog["sources"]}
    versions = {s["source_id"]: s["snapshot_id"] for s in result.get("semantic_versions", {}).get("snapshots", [])}
    entities = []
    for item in catalog["items"]:
        if item["id"] not in anchors or item["kind"] != "entity":
            continue
        shape = item["details"]["entity"]
        mapping = shape.get("mapping") or {}
        valid = shape["mapping_status"] == "current" and mapping.get("source_id") in allowed
        valid = valid and (not versions or versions.get(mapping["source_id"]) == mapping["snapshot_id"])
        entities.append(
            {
                "id": item["id"],
                "name": item["label"],
                "properties": [{**p, "column_id": p["column_id"] if valid else ""} for p in shape["properties"]],
                "mapping": mapping if valid else {},
                "mapping_status": "current" if valid else "unavailable",
            }
        )
    visible = {
        n["id"]
        for n in catalog["items"]
        if n["details"].get("status") == "published"
        and (
            not (n["details"].get("scope") or {}).get("source_ids")
            or set(n["details"]["scope"]["source_ids"]).intersection(allowed)
        )
    }
    # Related concept nodes are discovery material; their active, source-limited
    # definition is resolved again rather than trusting a saved edge's text.
    edges = [
        e
        for e in catalog["edges"]
        if e.get("editable")
        and e["source"] in visible
        and e["target"] in visible
        and (e["source"] in anchors or e["target"] in anchors)
    ][:30]
    # Stale field pairings remain visible for repair in the workbench, but never
    # leave it as usable model context.
    edges = [
        {**e, "implementation": {} if e.get("implementation_status") == "stale" else e.get("implementation", {})}
        for e in edges
    ]
    related_ids = {ref for edge in edges for ref in (edge["source"], edge["target"])} - anchors
    if entities or edges:
        context: dict[str, Any] = {
            "entities": entities[:20],
            "relations": edges,
            "related_knowledge": [
                {k: n[k] for k in ("id", "kind", "label", "description")}
                for n in catalog["items"]
                if n["id"] in related_ids
            ][:30],
            "usage": "semantic_navigation_only",
        }
        while len(json.dumps(context, ensure_ascii=False)) > 12000:
            context["truncated"] = True
            # Retain complete per-record statements; truncation is explicit.
            if context["related_knowledge"]:
                context["related_knowledge"].pop()
            elif context["entities"]:
                context["entities"].pop()
            elif context["relations"]:
                context["relations"].pop()
            else:
                break
        packs["ontology_context"] = context


def entity_seeds(term_ids: list[str], snapshots: dict, source_ids: list[str] | None) -> set[str]:
    """Resolve recalled entity identities to authorized current snapshot table/column seeds."""
    wanted = {"term:" + term_id for term_id in term_ids}
    shapes = [shape for shape in storage.records("entity") if shape["id"] in wanted and shape.get("mapping")]
    if not shapes:
        return set()
    sources, current_snapshots, _ = browser._catalog()
    tables = _physical(sources, current_snapshots)
    allowed = set(source_ids) if source_ids is not None else set(snapshots)
    refs = set()
    for shape in shapes:
        mapping = shape["mapping"]
        sid = mapping["source_id"]
        if sid not in allowed or sid not in snapshots or snapshots[sid].snapshot_id != mapping["snapshot_id"]:
            continue
        if not _mapping_valid(mapping, tables):
            continue
        refs.add(mapping["table_id"])
        refs.update(p["column_id"] for p in shape["properties"] if p.get("column_id"))
    return refs


def relation_seeds(
    term_ids: list[str], metric_keys: list[str], workspace_id: str, source_ids: list[str] | None
) -> dict:
    """Discover metrics/terms through explicit typed edges, rechecking current authority.

    Only measures links change metric discovery. Generic and business links do
    not imply a metric, filter or physical join. Saved views are never read.
    """
    result: dict[str, list[dict]] = {"metrics": [], "terms": []}
    if workspace_id != storage.workspace():
        return result
    edges = [e for e in storage.records("relation") if e.get("relation_type") == "measures"]
    if not edges:
        return result
    from .eligibility import resolve

    wanted_terms = {"term:" + t for t in term_ids}
    wanted_metrics = {"metric:" + key for key in metric_keys}
    seen = set()
    for edge in edges:
        if (
            (edge["source"], edge["target"]) in seen
            or not edge["source"].startswith("metric:")
            or not edge["target"].startswith("term:")
        ):
            continue
        if edge["target"] not in wanted_terms and edge["source"] not in wanted_metrics:
            continue
        metric = resolve(workspace_id, "metric", edge["source"][7:], source_ids=source_ids)
        term = resolve(workspace_id, "term", edge["target"][5:], source_ids=source_ids)
        if not metric.eligible or not term.eligible:
            continue
        if edge["target"] in wanted_terms:
            result["metrics"].append({"metric_key": edge["source"][7:], "term_id": edge["target"][5:]})
        if edge["source"] in wanted_metrics:
            result["terms"].append(term.view)
        seen.add((edge["source"], edge["target"]))
    return result


def apply_relation_scopes(assets: list[dict], source_ids: list[str] | None) -> list[dict]:
    """Overlay current typed rule applicability on read-side assets only.

    Rule conditions and document evidence remain in their authority rows. A
    removed edge stops extending applicability immediately, without rewriting
    the original scope or a published rule's immutable body.
    """
    if not assets:
        return assets
    from .eligibility import resolve

    by_ref = {}
    for asset in assets:
        for ref in (asset["asset_id"], asset.get("lineage_id") or asset["asset_id"], asset.get("supersedes_asset_id")):
            if ref:
                by_ref["knowledge:" + ref] = asset
    targets: dict[str, dict[str, set[str]]] = {}
    for edge in storage.records("relation"):
        if edge.get("relation_type") != "applies":
            continue
        if edge["source"] not in by_ref and edge["source"].startswith("knowledge:"):
            old = knowledge.get_asset(edge["source"][10:])
            root = (old or {}).get("lineage_id") or (old or {}).get("asset_id")
            if root and "knowledge:" + root in by_ref:
                by_ref[edge["source"]] = by_ref["knowledge:" + root]
        if edge["source"] not in by_ref:
            continue
        asset = by_ref[edge["source"]]
        if asset["asset_type"] != "rule":
            continue
        prefix, _, identity = edge["target"].partition(":")
        if prefix not in {"term", "metric"}:
            continue
        target = resolve(storage.workspace(), prefix, identity, source_ids=source_ids)
        if not target.eligible:
            continue
        key = "term_ids" if prefix == "term" else "metric_keys"
        targets.setdefault(asset["asset_id"], {}).setdefault(key, set()).add(identity)
    result = []
    for asset in assets:
        scope = dict(asset.get("scope") or {})
        if scope.get("workspace_wide") is True and not any(
            scope.get(k)
            for k in ("term_ids", "metric_keys", "table_ids", "column_ids", "entity_ids", "scenarios", "dimensions")
        ):
            result.append(asset)
            continue
        for key, refs in targets.get(asset["asset_id"], {}).items():
            scope[key] = sorted(set(scope.get(key) or []) | refs)
        result.append({**asset, "scope": scope})
    return result
