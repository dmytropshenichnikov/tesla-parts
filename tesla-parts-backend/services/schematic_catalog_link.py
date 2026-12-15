"""Прив'язка схем до підкатегорії каталогу за id (schematic.catalog_subcategory_id).

Вузол старого дерева схем -> підкатегорія: за schematic_node_map, інакше за
шляхом назв, лише один збіг; ні - NULL і схема «Без прив'язки». Свої фото
вузлів і моделей переносяться в schematic_image. Перша перебудова дерева
стирає старе дерево: відкат - лише з дампу таблиць schematic*.
"""
import re
from collections import defaultdict
from typing import Optional

from sqlalchemy import inspect as sa_inspect
from sqlalchemy import text


def norm(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).upper()


def norm_loose(value: Optional[str]) -> str:
    """Без уточнення в дужках: «Palisade (P3)» = «Palisade»."""
    return norm(re.sub(r"\([^)]*\)", " ", value or ""))


def ensure_columns(conn) -> None:
    conn.execute(text(
        "ALTER TABLE schematic ADD COLUMN IF NOT EXISTS catalog_subcategory_id integer "
        "REFERENCES subcategory(id) ON DELETE SET NULL"
    ))
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_schematic_catalog_subcategory_id "
        "ON schematic (catalog_subcategory_id)"
    ))
    conn.execute(text("ALTER TABLE category ADD COLUMN IF NOT EXISTS schematic_image varchar"))
    conn.execute(text("ALTER TABLE subcategory ADD COLUMN IF NOT EXISTS schematic_image varchar"))
    conn.execute(text("ALTER TABLE schematic_models ADD COLUMN IF NOT EXISTS from_catalog boolean"))


def rows(conn, sql):
    return [dict(r._mapping) for r in conn.execute(text(sql))]


def link_schematics(conn, apply: bool, rebind: bool = False, copy_photos: bool = False) -> dict:
    """Прив'язати схеми без catalog_subcategory_id. Повертає звіт і лічильники.

    copy_photos - лише для одноразового переходу зі старого дерева схем: при
    звичайній перебудові фото не копіюються, інакше очищене в адмінці фото
    поверталося б із дерева.
    """
    has_col = "catalog_subcategory_id" in {
        c["name"] for c in sa_inspect(conn).get_columns("schematic")
    }
    has_map = sa_inspect(conn).has_table("schematic_node_map")

    cats = {r["id"]: r for r in rows(conn, "SELECT id, name, image FROM category")}
    subs = {r["id"]: r for r in rows(
        conn, "SELECT id, name, image, category_id, parent_id FROM subcategory")}
    models = {r["id"]: r for r in rows(conn, "SELECT id, name, image FROM schematic_models")}
    nodes = {r["id"]: r for r in rows(
        conn, "SELECT id, model_id, parent_id, name, image FROM schematic_nodes")}
    cur_col = ", catalog_subcategory_id" if has_col else ", NULL AS catalog_subcategory_id"
    schems = rows(conn, "SELECT id, title, model, generation, section, subsystem, "
                        "schematic_node_id, schematic_model_id" + cur_col +
                        " FROM schematic ORDER BY id")
    node_map = rows(conn, "SELECT shop_subcategory_id, schematic_node_id FROM schematic_node_map") \
        if has_map else []

    subs_by_node = defaultdict(list)
    for m in node_map:
        if m["shop_subcategory_id"] in subs:
            subs_by_node[m["schematic_node_id"]].append(m["shop_subcategory_id"])

    children = defaultdict(list)
    roots_by_cat = defaultdict(list)
    for s in subs.values():
        if s["parent_id"] is None:
            roots_by_cat[s["category_id"]].append(s)
        else:
            children[s["parent_id"]].append(s)

    def node_chain(node_id):
        chain, seen = [], set()
        while node_id is not None and node_id in nodes and node_id not in seen:
            seen.add(node_id)
            chain.append(nodes[node_id])
            node_id = nodes[node_id]["parent_id"]
        return list(reversed(chain))

    def by_path(node_id) -> list:
        chain = node_chain(node_id)
        if not chain:
            return []
        model = models.get(chain[0]["model_id"])
        cat_ids = [c["id"] for c in cats.values() if model and norm(c["name"]) == norm(model["name"])]
        if len(cat_ids) != 1:
            return []
        level = roots_by_cat[cat_ids[0]]
        found = None
        for node in chain:
            hits = [s for s in level if norm(s["name"]) == norm(node["name"])]
            if not hits:
                hits = [s for s in level if norm_loose(s["name"]) == norm_loose(node["name"])]
            if len(hits) != 1:
                return []
            found = hits[0]
            level = children[found["id"]]
        return [found["id"]] if found else []

    def sub_path(sub_id) -> str:
        parts, seen = [], set()
        while sub_id is not None and sub_id in subs and sub_id not in seen:
            seen.add(sub_id)
            parts.append(subs[sub_id]["name"])
            sub_id = subs[sub_id]["parent_id"]
        s0 = subs.get(next(iter(seen))) if seen else None
        cat = cats.get(s0["category_id"])["name"] if s0 and cats.get(s0["category_id"]) else ""
        return " / ".join([cat] + list(reversed(parts)))

    def resolve(node_id):
        cands = list(dict.fromkeys(subs_by_node.get(node_id, [])))
        how = "map"
        if len(cands) > 1 and node_id in nodes:
            named = [c for c in cands if norm(subs[c]["name"]) == norm(nodes[node_id]["name"])]
            cands, how = named, "map+name"
        if not cands and node_id is not None:
            cands, how = by_path(node_id), "path"
        return (cands[0] if len(cands) == 1 else None), how

    report, updates = [], {}
    for sc in schems:
        node_id = sc["schematic_node_id"]
        target, how = resolve(node_id)
        note = ""
        if node_id is None:
            note = "схема без вузла дерева схем"
        elif target is None:
            note = "немає однозначної підкатегорії каталогу"
            how = "-"
        elif norm(subs[target]["name"]) != norm(nodes.get(node_id, {}).get("name")):
            note = "назва вузла і підкатегорії різні"
        if target is not None and (sc["catalog_subcategory_id"] is None or rebind):
            updates[sc["id"]] = target
        report.append({
            "schematic_id": sc["id"], "title": sc["title"],
            "was": " / ".join([sc["model"], sc["generation"], sc["section"], sc["subsystem"]]),
            "node_id": node_id, "how": how,
            "catalog_subcategory_id": target if target is not None else "",
            "catalog_path": sub_path(target) if target is not None else "",
            "already": sc["catalog_subcategory_id"] or "", "note": note,
        })

    # Фото для меню схем: кожен вузол із фото, не лише вузли зі схемами
    photo_sub, photo_conflict = {}, []
    for node_id, node in nodes.items():
        if not node["image"]:
            continue
        sid, _ = resolve(node_id)
        if sid is None or node["image"] == subs[sid]["image"]:
            continue
        if sid in photo_sub and photo_sub[sid] != node["image"]:
            photo_conflict.append(sid)
            continue
        photo_sub[sid] = node["image"]
    photo_cat = {}
    for m in models.values():
        for c in cats.values():
            if norm(c["name"]) == norm(m["name"]) and m["image"] and m["image"] != c["image"]:
                photo_cat[c["id"]] = m["image"]

    if apply:
        for sid, cid in updates.items():
            conn.execute(text("UPDATE schematic SET catalog_subcategory_id=:c WHERE id=:s"),
                         {"c": cid, "s": sid})
        for sid, img in (photo_sub.items() if copy_photos else []):
            conn.execute(text("UPDATE subcategory SET schematic_image=:i "
                              "WHERE id=:s AND (schematic_image IS NULL OR schematic_image='')"),
                         {"i": img, "s": sid})
        for cid, img in (photo_cat.items() if copy_photos else []):
            conn.execute(text("UPDATE category SET schematic_image=:i "
                              "WHERE id=:c AND (schematic_image IS NULL OR schematic_image='')"),
                         {"i": img, "c": cid})

    by_how = defaultdict(int)
    for r in report:
        by_how[r["how"]] += 1
    return {"report": report, "to_bind": len(updates), "by_how": dict(by_how),
            "unbound": sum(1 for r in report if not r["catalog_subcategory_id"]),
            "photo_sub": len(photo_sub), "photo_cat": len(photo_cat),
            "photo_conflicts": sorted(set(photo_conflict)), "schematics": len(schems)}
