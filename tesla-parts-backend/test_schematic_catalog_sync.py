"""Дерево схем = відображення каталогу: схема тримається за id підкатегорії.

Локальна SQLite у пам'яті, без мережі й без Telegram.
Запуск: python -m pytest test_schematic_catalog_sync.py -q
"""
from sqlalchemy import text
from sqlmodel import Session, SQLModel, create_engine
from sqlalchemy.pool import StaticPool

import models  # noqa: F401  (реєстрація таблиць)
from models import Category, Schematic, Subcategory
from services.schematic_tree_sync import sync_schematic_tree


def _engine():
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(eng)
    with eng.begin() as conn:
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS schematic_node_map (shop_subcategory_id INTEGER PRIMARY KEY, "
            "schematic_node_id INTEGER NOT NULL, schematic_model_id INTEGER NOT NULL)"))
    return eng


def _seed(eng):
    with Session(eng) as s:
        m3 = Category(id=2, name="Model 3", image="cat.webp")
        acc = Category(id=9, name="Аксесуари", show_in_schematics=False)
        s.add_all([m3, acc])
        s.add_all([
            Subcategory(id=10, name="Classic", code="2017-2023", category_id=2, image="gen.webp"),
            Subcategory(id=11, name="КУЗОВ", category_id=2, parent_id=10, image="body.webp",
                        schematic_image="body-schemes.webp"),
            Subcategory(id=12, name="ПАНЕЛЬ БАМПЕРА", category_id=2, parent_id=11),
            Subcategory(id=13, name="Highland", code="2024 - ...", category_id=2),
        ])
        s.add_all([
            Schematic(id=1, title="Бампер", model="?", generation="?", section="?", subsystem="?",
                      image_url="a.webp", catalog_subcategory_id=12),
            Schematic(id=2, title="Бампер 2", model="?", generation="?", section="?", subsystem="?",
                      image_url="b.webp", catalog_subcategory_id=12),
        ])
        s.commit()


def _sync(eng):
    with eng.begin() as conn:
        return sync_schematic_tree(conn)


def _row(eng, sid):
    with eng.connect() as conn:
        return conn.execute(text(
            "SELECT schematic_node_id, catalog_subcategory_id, model, generation, section, subsystem "
            "FROM schematic WHERE id=:i"), {"i": sid}).one()


def test_tree_mirrors_catalog_and_schematics_follow_moves():
    eng = _engine()
    _seed(eng)
    stats = _sync(eng)
    assert stats["nodes"] == 4 and stats["bound"] == 2 and stats["orphan"] == 0
    with eng.connect() as conn:
        node = conn.execute(text("SELECT model_id, parent_id, image FROM schematic_nodes WHERE id=11")).one()
        hidden = conn.execute(text("SELECT show_in_schematics FROM schematic_models WHERE id=9")).scalar()
    assert node.model_id == 2 and node.parent_id == 10
    assert node.image == "body-schemes.webp"          # своє фото для меню схем
    assert not hidden                                  # прихована категорія лишається прихованою
    assert tuple(_row(eng, 1)) == (12, 12, "Model 3", "Classic", "КУЗОВ", "ПАНЕЛЬ БАМПЕРА")
    assert _row(eng, 2)[0] == 12                       # дві схеми в одній підкатегорії

    # Перейменування і перенесення в інше покоління
    with eng.begin() as conn:
        conn.execute(text("UPDATE subcategory SET name='ПАНЕЛЬ ПЕРЕДНЬОГО БАМПЕРА' WHERE id=12"))
        conn.execute(text("UPDATE subcategory SET parent_id=13 WHERE id=11"))
    _sync(eng)
    assert tuple(_row(eng, 1)) == (12, 12, "Model 3", "Highland", "КУЗОВ", "ПАНЕЛЬ ПЕРЕДНЬОГО БАМПЕРА")

    # Новий рівень зверху
    with eng.begin() as conn:
        conn.execute(text("INSERT INTO subcategory (id, name, category_id, parent_id, sort_order) "
                          "VALUES (14, 'ЗОВНІШНІ', 2, 13, 0)"))
        conn.execute(text("UPDATE subcategory SET parent_id=14 WHERE id=11"))
    _sync(eng)
    assert _row(eng, 1)[0] == 12 and _row(eng, 1)[4] == "ЗОВНІШНІ"


def test_deleted_subcategory_leaves_schematic_unbound_not_deleted():
    eng = _engine()
    _seed(eng)
    _sync(eng)
    with eng.begin() as conn:
        # як ON DELETE SET NULL у Postgres
        conn.execute(text("UPDATE schematic SET catalog_subcategory_id=NULL WHERE catalog_subcategory_id=12"))
        conn.execute(text("DELETE FROM subcategory WHERE id=12"))
    stats = _sync(eng)
    assert stats["orphan"] == 2
    assert _row(eng, 1)[0] is None
    with eng.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM schematic")).scalar() == 2


def test_legacy_node_binding_is_adopted():
    """Запис зі старої вкладки адмінки (лише schematic_node_id) не губиться."""
    eng = _engine()
    _seed(eng)
    _sync(eng)
    with eng.begin() as conn:
        conn.execute(text("UPDATE schematic SET catalog_subcategory_id=NULL, schematic_node_id=12 WHERE id=2"))
    _sync(eng)
    assert _row(eng, 2)[1] == 12


def _hand_made_tree(eng, with_map=True):
    """Старе ручне дерево схем (id вузлів не як у каталозі) і каталог."""
    with Session(eng) as s:
        s.add(Category(id=2, name="Model 3", image="cat-model.png"))
        s.add_all([
            Subcategory(id=10, name="Classic", code="2017-2023", category_id=2),
            Subcategory(id=11, name="КУЗОВ", category_id=2, parent_id=10),
            Subcategory(id=12, name="ПАНЕЛЬ БАМПЕРА", category_id=2, parent_id=11, image="cat.png"),
            Subcategory(id=13, name="Palisade", code="2025 - ...", category_id=2, image="cat-p.png"),
            Subcategory(id=14, name="ДВЕРІ", category_id=2, parent_id=11, image="door.png"),
            Subcategory(id=15, name="ДАХ", category_id=2, parent_id=11),
            Subcategory(id=16, name="ДАХ", category_id=2, parent_id=11),
        ])
        s.commit()
    with eng.begin() as conn:
        conn.execute(text("INSERT INTO schematic_models (id, name, image, sort_order, show_in_schematics, created_at) "
                          "VALUES (1, 'Model 3', 'node-model.png', 0, 1, CURRENT_TIMESTAMP)"))
        for nid, parent, name, code, image in (
            (100, None, "Classic", "2017-2023", None),
            (101, 100, "КУЗОВ", None, None),
            (102, 101, "ПАНЕЛЬ БАМПЕРА", None, "node-panel.png"),
            (103, None, "Palisade (P3)", "2025 - ...", "node-p3.png"),
            (104, 101, "ДВЕРІ", None, "node-door.png"),
            (105, 101, "ДАХ", None, None),
        ):
            conn.execute(text("INSERT INTO schematic_nodes (id, model_id, parent_id, name, code, image, "
                              "photo_placement, sort_order) VALUES (:i, 1, :p, :n, :c, :img, 'left', 0)"),
                         {"i": nid, "p": parent, "n": name, "c": code, "img": image})
        for shop_id, node_id in ((10, 100), (11, 101), (12, 102)) if with_map else ():
            conn.execute(text("INSERT INTO schematic_node_map VALUES (:s, :n, 1)"), {"s": shop_id, "n": node_id})
        for sid, node_id, model_id in ((1, 102, None), (2, 104, None), (3, 105, None), (4, None, 1)):
            conn.execute(text("INSERT INTO schematic (id, title, model, generation, section, subsystem, image_url, "
                              "sort_order, rotation_deg, schematic_node_id, schematic_model_id, created_at) "
                              "VALUES (:i, 'S', 'Model 3', 'Classic', '', '', 'x.webp', 0, 0, :n, :m, CURRENT_TIMESTAMP)"),
                         {"i": sid, "n": node_id, "m": model_id})


def _photo(eng, sub_id):
    with eng.connect() as conn:
        return conn.execute(text("SELECT schematic_image FROM subcategory WHERE id=:i"), {"i": sub_id}).scalar()


def test_first_sync_links_schematics_and_keeps_tree_photos():
    eng = _engine()
    _hand_made_tree(eng)
    _sync(eng)
    assert _row(eng, 1)[1] == 12                       # за картою
    assert _row(eng, 2)[1] == 14                       # вузла немає в карті - за шляхом
    assert _row(eng, 3)[1] is None                     # дві підкатегорії «ДАХ» - без вгадувань
    assert _photo(eng, 12) == "node-panel.png"         # фото вузла з карти
    assert _photo(eng, 14) == "node-door.png"          # фото вузла, знайденого за шляхом
    assert _photo(eng, 13) == "node-p3.png"            # «Palisade (P3)» = «Palisade», вузол без схем
    with eng.connect() as conn:
        assert conn.execute(text("SELECT schematic_image FROM category WHERE id=2")).scalar() == "node-model.png"
        model_level = conn.execute(text(
            "SELECT schematic_model_id, schematic_node_id FROM schematic WHERE id=4")).one()
    assert tuple(model_level) == (2, None)             # схема на моделі лишилась на моделі

    # Повторна перебудова нічого не повертає: очищене в адмінці фото лишається порожнім.
    with eng.begin() as conn:
        conn.execute(text("UPDATE subcategory SET schematic_image=NULL WHERE id=12"))
    _sync(eng)
    assert _photo(eng, 12) is None
    assert _row(eng, 1)[1] == 12 and _row(eng, 2)[1] == 14


def test_sync_creates_missing_node_map():
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(eng)
    _seed(eng)
    stats = _sync(eng)
    assert stats["bound"] == 2
    with eng.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM schematic_node_map")).scalar() == 4


def test_hand_made_tree_without_map_keeps_photos():
    eng = _engine()
    _hand_made_tree(eng, with_map=False)
    _sync(eng)
    assert _row(eng, 1)[1] == 12 and _row(eng, 2)[1] == 14   # за шляхом
    assert _photo(eng, 12) == "node-panel.png" and _photo(eng, 14) == "node-door.png"
    with eng.connect() as conn:
        assert conn.execute(text("SELECT schematic_model_id FROM schematic WHERE id=4")).scalar() == 2


def test_model_level_schematic_without_subcategories_survives_rename():
    eng = _engine()
    with Session(eng) as s:
        s.add(Category(id=2, name="Model 3"))
        s.commit()
    _sync(eng)
    with eng.begin() as conn:
        conn.execute(text("INSERT INTO schematic (id, title, model, generation, section, subsystem, image_url, "
                          "sort_order, rotation_deg, schematic_model_id, created_at) "
                          "VALUES (1, 'S', 'Model 3', '', '', '', 'x.webp', 0, 0, 2, CURRENT_TIMESTAMP)"))
        conn.execute(text("UPDATE category SET name='Tesla Model 3' WHERE id=2"))
    _sync(eng)
    with eng.connect() as conn:
        row = conn.execute(text("SELECT schematic_model_id, model FROM schematic WHERE id=1")).one()
    assert tuple(row) == (2, "Tesla Model 3")
