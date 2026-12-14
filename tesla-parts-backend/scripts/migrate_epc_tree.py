"""Міграція на окреме дерево схем (schematic_models / schematic_nodes).

Що робить:
- створює таблиці дерева схем і мапінгу, колонку schematic.schematic_node_id;
- сіє моделі й вузли з поточного каталогу магазину (Category/Subcategory),
  пропускаючи категорії-варіанти так само, як model-options;
- переприв'язує схеми на нові вузли: спершу за карткою старого
  subcategory_id, далі за текстовим шляхом (модель/покоління/розділ/підсистема)
  усередині нового дерева;
- зануляє старий schematics.subcategory_id (відкат - із бекапу CSV/dump,
  див. нижче).

Каталог магазину, товари і хотспоти (product_id) не чіпаються.

Запуск (у контейнері бекенду): python scripts/migrate_epc_tree.py [--rebind]
Ідемпотентно: якщо моделі вже посіяні - лише переприв'язка з --rebind.

Відкат:
1. UPDATE schematic SET subcategory_id = <зі збереженого CSV>, schematic_node_id = NULL;
2. за потреби DROP TABLE schematic_nodes/schematic_models/schematic_node_map
   і ALTER TABLE schematic DROP COLUMN schematic_node_id;
3. повернути попередній деплой бекенду+адмінки.
"""
import re
import sys

from sqlalchemy import text

from database import engine

BASE_GENERATION_NAMES = {
    "СТАНДАРТНА", "СТАНДАРТНЕ", "STANDARD", "CLASSIC", "BASE", "БАЗОВА", "DEFAULT",
}
ACCESSORY_KEYWORDS = ("аксесуар", "аксессуар", "accessor")


def norm_key(value):
    return re.sub(r"\s+", " ", (value or "").strip()).upper()


def generation_key(value):
    key = norm_key(value)
    return "classic" if key in BASE_GENERATION_NAMES else key


def is_base_generation(value):
    return norm_key(value) in BASE_GENERATION_NAMES


_GENERATION_CODE_RE = re.compile(
    r"\s*((?:19|20)\d{2})\s*(?:-|\.\s*\.\s*\.+)(?!\d)"
)


def year_start(code):
    """Единое правило поколения: год 19xx/20xx + дефис или многоточие.

    Раньше здесь матчился любой 4-значный год ("1111", "2025", "2100-")
    считался поколением - расхождение с routers/schematics.py убрано.
    Одиночный год без дефиса/многоточия поколением не считается.
    """
    match = _GENERATION_CODE_RE.match(code or "")
    return int(match.group(1)) if match else None


def is_generation(node):
    return node["parent_id"] is None and year_start(node.get("code")) is not None


def generation_label(node):
    code = (node.get("code") or "").strip()
    return f"{node['name']} {code}".strip() if code else node["name"]


def base_category_name(name, all_names):
    low = (name or "").strip().lower()
    if not low:
        return None
    base = None
    for candidate in all_names:
        cand = (candidate or "").strip()
        if not cand or cand.lower() == low:
            continue
        if low.startswith(cand.lower() + " ") and (base is None or len(cand) > len(base)):
            base = cand
    return base


DDL = [
    """
    CREATE TABLE IF NOT EXISTS schematic_models (
        id SERIAL PRIMARY KEY,
        name VARCHAR NOT NULL,
        image VARCHAR,
        sort_order INTEGER NOT NULL DEFAULT 0,
        show_in_schematics BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMP NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS schematic_nodes (
        id SERIAL PRIMARY KEY,
        model_id INTEGER NOT NULL REFERENCES schematic_models(id),
        parent_id INTEGER REFERENCES schematic_nodes(id),
        name VARCHAR NOT NULL,
        code VARCHAR,
        image VARCHAR,
        sort_order INTEGER NOT NULL DEFAULT 0
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS schematic_node_map (
        shop_subcategory_id INTEGER PRIMARY KEY,
        schematic_node_id INTEGER NOT NULL REFERENCES schematic_nodes(id),
        schematic_model_id INTEGER NOT NULL REFERENCES schematic_models(id)
    )
    """,
    """
    ALTER TABLE schematic
    ADD COLUMN IF NOT EXISTS schematic_node_id INTEGER REFERENCES schematic_nodes(id)
    """,
]


def main():
    rebind_only = "--rebind" in sys.argv
    with engine.begin() as conn:
        for stmt in DDL:
            conn.execute(text(stmt))

        existing_models = conn.execute(text("SELECT count(*) FROM schematic_models")).scalar()
        categories = conn.execute(
            text(
                "SELECT id, name, image, sort_order, show_in_schematics FROM category "
                "ORDER BY sort_order DESC, id"
            )
        ).mappings().all()
        subcategories = conn.execute(
            text(
                "SELECT id, name, code, image, parent_id, category_id, sort_order "
                "FROM subcategory ORDER BY sort_order DESC, id"
            )
        ).mappings().all()
        cat_names = [c["name"] for c in categories if c["name"]]

        subs_by_category: dict = {}
        for sub in subcategories:
            subs_by_category.setdefault(sub["category_id"], []).append(dict(sub))

        id_map: dict = {}  # old subcategory id -> new node id
        seeded_models: dict = {}  # norm_key(name) -> (model_id, name)

        if not existing_models and not rebind_only:
            for cat in categories:
                name = (cat["name"] or "").strip()
                if not name:
                    continue
                # Категорії-варіанти (у яких є базова) окремих моделей схем не мають -
                # так само, як їх не показував model-options.
                if base_category_name(name, cat_names):
                    continue
                model_id = conn.execute(
                    text(
                        "INSERT INTO schematic_models (name, image, sort_order, show_in_schematics) "
                        "VALUES (:name, :image, :sort_order, :show) RETURNING id"
                    ),
                    {
                        "name": name,
                        "image": cat["image"],
                        "sort_order": cat["sort_order"] or 0,
                        "show": bool(cat["show_in_schematics"])
                        if cat["show_in_schematics"] is not None
                        else True,
                    },
                ).scalar()
                seeded_models[norm_key(name)] = (model_id, name)

                cat_subs = subs_by_category.get(cat["id"], [])
                children: dict = {}
                for sub in cat_subs:
                    children.setdefault(sub["parent_id"], []).append(sub)

                def seed(node, parent_new_id):
                    new_id = conn.execute(
                        text(
                            "INSERT INTO schematic_nodes "
                            "(model_id, parent_id, name, code, image, sort_order) "
                            "VALUES (:m, :p, :n, :c, :i, :s) RETURNING id"
                        ),
                        {
                            "m": model_id,
                            "p": parent_new_id,
                            "n": node["name"],
                            "c": node.get("code"),
                            "i": node.get("image"),
                            "s": node["sort_order"] or 0,
                        },
                    ).scalar()
                    id_map[node["id"]] = new_id
                    conn.execute(
                        text(
                            "INSERT INTO schematic_node_map "
                            "(shop_subcategory_id, schematic_node_id, schematic_model_id) "
                            "VALUES (:old, :new, :m) ON CONFLICT DO NOTHING"
                        ),
                        {"old": node["id"], "new": new_id, "m": model_id},
                    )
                    for child in children.get(node["id"], []):
                        seed(child, new_id)

                for root in children.get(None, []):
                    seed(root, None)
        else:
            # Пересів не робимо: мапінг і моделі читаємо з уже посіяного дерева.
            for row in conn.execute(
                text("SELECT shop_subcategory_id, schematic_node_id FROM schematic_node_map")
            ).all():
                id_map[row[0]] = row[1]
            for row in conn.execute(text("SELECT id, name FROM schematic_models")).all():
                seeded_models[norm_key(row[1])] = (row[0], row[1])

        # --- текстові шляхи для fallback-прив'язки ---
        new_nodes = conn.execute(
            text(
                "SELECT id, model_id, parent_id, name, code, image, sort_order "
                "FROM schematic_nodes ORDER BY sort_order DESC, id"
            )
        ).mappings().all()
        children_new: dict = {}
        nodes_by_model: dict = {}
        for n in new_nodes:
            node = dict(n)
            children_new.setdefault(node["parent_id"], []).append(node)
            nodes_by_model.setdefault(node["model_id"], []).append(node)

        def find_by_text_path(sch):
            model_key = norm_key(sch["model"])
            found = seeded_models.get(model_key)
            if found is None:
                base = base_category_name((sch["model"] or "").strip(), cat_names)
                if base:
                    found = seeded_models.get(norm_key(base))
            if found is None:
                stripped = re.sub(r"^tesla\s+", "", (sch["model"] or "").strip(), flags=re.IGNORECASE)
                found = seeded_models.get(norm_key(stripped))
            if found is None:
                return None
            model_id, _model_name = found
            model_nodes = nodes_by_model.get(model_id, [])
            roots = [n for n in model_nodes if n["parent_id"] is None]
            gen_value = sch["generation"] or ""
            gen_key = generation_key(gen_value)
            gen_node = None
            is_flat_req = gen_value.strip().lower() in ("", "__flat__", "flat", "без покоління", "без поколения", "no generation")
            if gen_key and not is_flat_req:
                gens = [n for n in roots if is_generation(n)]
                gen_node = next(
                    (
                        n for n in gens
                        if generation_key(n["name"]) == gen_key
                        or norm_key(n["name"]) == gen_key
                        or norm_key(generation_label(n)) == gen_key
                    ),
                    None,
                )
                if gen_node is None and is_base_generation(gen_value) and gens:
                    gen_node = sorted(gens, key=lambda n: (year_start(n.get("code")) or 0, n["id"]))[0]
            section_name = (sch["section"] or "").strip()
            if not section_name:
                return gen_node["id"] if gen_node else None
            parent_id = gen_node["id"] if gen_node else None
            section = next(
                (n for n in children_new.get(parent_id, []) if norm_key(n["name"]) == norm_key(section_name)),
                None,
            )
            if section is None and gen_node is not None:
                section = next(
                    (
                        n for n in roots
                        if not is_generation(n) and norm_key(n["name"]) == norm_key(section_name)
                    ),
                    None,
                )
            if section is None:
                return None
            subsystem_name = (sch["subsystem"] or "").strip()
            if subsystem_name:
                sub = next(
                    (n for n in children_new.get(section["id"], []) if norm_key(n["name"]) == norm_key(subsystem_name)),
                    None,
                )
                if sub is not None:
                    return sub["id"]
            return section["id"]

        schematics = conn.execute(
            text(
                "SELECT id, model, generation, section, subsystem, subcategory_id "
                "FROM schematic ORDER BY id"
            )
        ).mappings().all()

        bound_by_map = bound_by_text = unbound = 0
        for sch in schematics:
            new_id = None
            if sch["subcategory_id"] is not None and sch["subcategory_id"] in id_map:
                new_id = id_map[sch["subcategory_id"]]
                bound_by_map += 1
            else:
                new_id = find_by_text_path(sch)
                if new_id is not None:
                    bound_by_text += 1
                else:
                    unbound += 1
            conn.execute(
                text(
                    "UPDATE schematic SET schematic_node_id = :new_id, subcategory_id = NULL "
                    "WHERE id = :id"
                ),
                {"new_id": new_id, "id": sch["id"]},
            )

        node_count = conn.execute(text("SELECT count(*) FROM schematic_nodes")).scalar()
        model_count = conn.execute(text("SELECT count(*) FROM schematic_models")).scalar()
        print(
            "MIGRATION_DONE "
            f"models={model_count} nodes={node_count} schematics={len(schematics)} "
            f"bound_by_map={bound_by_map} bound_by_text={bound_by_text} unbound={unbound}"
        )


if __name__ == "__main__":
    main()
