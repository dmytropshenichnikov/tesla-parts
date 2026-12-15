"""Дерево схем = відображення каталогу: schematic_models/nodes/node_map
перебудовуються з Category/Subcategory (id ті самі) після кожної зміни каталогу.
Схема тримається за catalog_subcategory_id (або за моделлю - schematic_model_id).
"""
import logging
from typing import Dict, List, Optional

from sqlalchemy import text

from services.schematic_catalog_link import link_schematics, norm

log = logging.getLogger(__name__)

_LOCK_KEY = 0x53434854  # pg_advisory_xact_lock: одна перебудова за раз


def _is_generation(sub: dict) -> bool:
    """Те саме правило, що й у меню схем (routers/schematics.py)."""
    from routers.schematics import _is_generation_code
    return sub["parent_id"] is None and _is_generation_code(sub.get("code"))


def _base_category_name(name: str, all_names: List[str]) -> Optional[str]:
    low = (name or "").strip().lower()
    base = None
    for candidate in all_names:
        cand = (candidate or "").strip()
        if not cand or cand.lower() == low:
            continue
        if low.startswith(cand.lower() + " ") and (base is None or len(cand) > len(base)):
            base = cand
    return base


def sync_schematic_tree(conn) -> Dict[str, int]:
    """Перебудувати дерево схем з каталогу в межах транзакції conn."""
    if conn.dialect.name == "postgresql":
        conn.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _LOCK_KEY})
    # На чистій базі карти немає: її створював лише scripts/migrate_epc_tree.py.
    conn.execute(text(
        "CREATE TABLE IF NOT EXISTS schematic_node_map ("
        "shop_subcategory_id INTEGER PRIMARY KEY, "
        "schematic_node_id INTEGER NOT NULL REFERENCES schematic_nodes(id), "
        "schematic_model_id INTEGER NOT NULL REFERENCES schematic_models(id))"))

    # Рядки зі старою прив'язкою лише до вузла дерева (перший запуск цієї
    # версії або запис зі старої вкладки адмінки) - спершу до каталогу.
    legacy = conn.execute(text(
        "SELECT count(*) FROM schematic WHERE catalog_subcategory_id IS NULL "
        "AND schematic_node_id IS NOT NULL")).scalar()
    # Дерево ще ручне (є моделі, створені не перебудовою) - перший запуск цієї
    # версії: разом із прив'язкою перенести фото дерева в schematic_image.
    tree_is_catalog = not conn.execute(text(
        "SELECT count(*) FROM schematic_models WHERE from_catalog IS NOT TRUE")).scalar()
    if legacy or not tree_is_catalog:
        link_schematics(conn, apply=True, copy_photos=not tree_is_catalog)

    cats = [dict(r._mapping) for r in conn.execute(text(
        "SELECT id, name, image, schematic_image, sort_order, show_in_schematics FROM category ORDER BY id"))]
    subs = {r.id: dict(r._mapping) for r in conn.execute(text(
        "SELECT id, name, code, image, schematic_image, parent_id, category_id, sort_order FROM subcategory"))}
    cat_names = [c["name"] for c in cats if c["name"]]
    model_cats = {c["id"]: c for c in cats
                  if (c["name"] or "").strip() and not _base_category_name(c["name"], cat_names)}
    nodes = {sid: s for sid, s in subs.items() if s["category_id"] in model_cats}

    # Схеми прямо на моделі тримаються за id категорії. Лише при переході з
    # ручного дерева (там інші id моделей) - за назвою моделі.
    model_level = conn.execute(text(
        "SELECT s.id, s.schematic_model_id AS model_id, m.name FROM schematic s "
        "LEFT JOIN schematic_models m ON m.id = s.schematic_model_id "
        "WHERE s.catalog_subcategory_id IS NULL AND s.schematic_node_id IS NULL "
        "AND s.schematic_model_id IS NOT NULL")).all()

    conn.execute(text("UPDATE schematic SET schematic_node_id = NULL, schematic_model_id = NULL"))
    conn.execute(text("DELETE FROM schematic_node_map"))
    conn.execute(text("DELETE FROM schematic_nodes"))
    conn.execute(text("DELETE FROM schematic_models"))

    def _execute_many(sql, params):  # INSERT і UPDATE пачкою
        if params:
            conn.execute(text(sql), params)

    _execute_many(
        "INSERT INTO schematic_models (id, name, image, sort_order, show_in_schematics, created_at, from_catalog) "
        "VALUES (:id, :name, :image, :so, :show, CURRENT_TIMESTAMP, TRUE)",
        [{"id": c["id"], "name": c["name"].strip(), "image": c["schematic_image"] or c["image"],
          "so": c["sort_order"] or 0,
          "show": True if c["show_in_schematics"] is None else bool(c["show_in_schematics"])}
         for c in model_cats.values()])
    _execute_many(
        "INSERT INTO schematic_nodes (id, model_id, parent_id, name, code, image, photo_placement, sort_order) "
        "VALUES (:id, :m, NULL, :name, :code, :image, 'left', :so)",
        [{"id": s["id"], "m": s["category_id"], "name": s["name"], "code": s["code"],
          "image": s["schematic_image"] or s["image"], "so": s["sort_order"] or 0}
         for s in nodes.values()])
    _execute_many(
        "UPDATE schematic_nodes SET parent_id = :p WHERE id = :id",
        [{"p": s["parent_id"], "id": s["id"]} for s in nodes.values()
         if s["parent_id"] is not None and s["parent_id"] in nodes])
    _execute_many(
        "INSERT INTO schematic_node_map (shop_subcategory_id, schematic_node_id, schematic_model_id) "
        "VALUES (:id, :id, :m)",
        [{"id": s["id"], "m": s["category_id"]} for s in nodes.values()])

    def chain(sid):
        out, seen = [], set()
        while sid is not None and sid in subs and sid not in seen:
            seen.add(sid)
            out.append(subs[sid])
            sid = subs[sid]["parent_id"]
        return list(reversed(out))

    bound = orphan = 0
    placed = []
    for row in conn.execute(text("SELECT id, catalog_subcategory_id FROM schematic")).all():
        sid = row.catalog_subcategory_id
        if sid is None or sid not in nodes:
            orphan += 1
            continue
        path = chain(sid)
        gen = (path[0]["name"] or "").strip() if path and _is_generation(path[0]) else ""
        rest = path[1:] if gen else path
        placed.append({
            "n": sid, "m": None, "model": model_cats[nodes[sid]["category_id"]]["name"].strip(), "gen": gen,
            "sec": (rest[0]["name"] or "").strip() if rest else "",
            "sub": (rest[-1]["name"] or "").strip() if len(rest) > 1 else "", "id": row.id})
        bound += 1
    by_name: Dict[str, list] = {}
    for c in model_cats.values():
        by_name.setdefault(norm(c["name"]), []).append(c)
    for row in model_level:
        if tree_is_catalog:
            cat = model_cats.get(row.model_id)
        else:
            same = by_name.get(norm(row.name or ""), [])
            cat = same[0] if len(same) == 1 else None
        if cat is None:
            continue
        placed.append({"n": None, "m": cat["id"], "model": cat["name"].strip(), "gen": "",
                       "sec": "", "sub": "", "id": row.id})
        bound += 1
        orphan -= 1
    _execute_many(
        "UPDATE schematic SET schematic_node_id = :n, schematic_model_id = :m, model = :model, "
        "generation = :gen, section = :sec, subsystem = :sub WHERE id = :id",
        placed)

    if conn.dialect.name == "postgresql":
        for table in ("schematic_models", "schematic_nodes"):
            conn.execute(text(
                f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), "
                f"COALESCE((SELECT max(id) FROM {table}), 0) + 1, false)"))

    stats = {"models": len(model_cats), "nodes": len(nodes), "bound": bound, "orphan": orphan}
    log.info("schematic tree synced from catalog: %s", stats)
    return stats


def sync_schematic_tree_now(engine) -> Dict[str, int]:
    """Окрема транзакція: після commit змін каталогу або на старті."""
    with engine.begin() as conn:
        return sync_schematic_tree(conn)
