"""Схеми й каталог через HTTP - так, як ними працює адмінка.

Дерево схем будується з каталогу: ручна правка дерева - 409, перенесення й
перейменування в «Категоріях» схему не губить, видалення підкатегорії
лишає схему «без прив'язки», звідти її прив'язують вручну.
Локальна SQLite у пам'яті, без мережі й без Telegram.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import Category, Schematic, Subcategory
from services.schematic_tree_sync import sync_schematic_tree_now


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with engine.begin() as conn:
        # Таблиця як у scripts/migrate_epc_tree.py - у models.py її немає.
        conn.execute(text(
            "CREATE TABLE schematic_node_map (shop_subcategory_id INTEGER PRIMARY KEY, "
            "schematic_node_id INTEGER NOT NULL, schematic_model_id INTEGER NOT NULL)"))
    with Session(engine) as s:
        s.add(Category(id=2, name="Model 3", sort_order=0))
        s.add_all([
            Subcategory(id=10, name="Classic", code="2017-2023", category_id=2),
            Subcategory(id=11, name="КУЗОВ", category_id=2, parent_id=10),
            Subcategory(id=12, name="ПАНЕЛЬ БАМПЕРА", category_id=2, parent_id=11),
            Subcategory(id=15, name="ПОРОГИ", category_id=2, parent_id=11),
            Subcategory(id=13, name="Highland", code="2024 - ...", category_id=2),
        ])
        s.add_all([
            Schematic(id=1, title="Бампер", model="?", generation="?", section="?",
                      subsystem="?", image_url="a.webp", catalog_subcategory_id=12),
            Schematic(id=2, title="Пороги", model="?", generation="?", section="?",
                      subsystem="?", image_url="b.webp", catalog_subcategory_id=15),
        ])
        s.commit()
    sync_schematic_tree_now(engine)

    def override_session():
        with Session(engine) as req_session:
            yield req_session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()


def _schematic(client, sid):
    res = client.get(f"/schematics/{sid}")
    assert res.status_code == 200, res.text
    return res.json()


def _ids_for_subcategory(client, sub_id):
    res = client.get(f"/schematics/for-subcategory/{sub_id}")
    assert res.status_code == 200, res.text
    return {item["id"] for item in res.json()["schematics"]}


def _unassigned_ids(client):
    res = client.get("/schematics", params={"unassigned": "true"})
    assert res.status_code == 200, res.text
    return {item["id"] for item in res.json()}


def test_tree_edit_endpoints_are_read_only(client):
    calls = [
        client.post("/schematics/tree/models", data={"name": "Cybertruck"}),
        client.put("/schematics/tree/models/2", data={"name": "Model 3 new"}),
        client.post("/schematics/tree/nodes", data={"model_id": 2, "name": "НОВИЙ"}),
        client.put("/schematics/tree/nodes/12", data={"name": "ІНША НАЗВА"}),
        client.delete("/schematics/tree/nodes/12"),
        client.post("/schematics/tree/nodes/reorder", json=[{"id": 12, "sort_order": 5}]),
    ]
    assert [r.status_code for r in calls] == [409] * len(calls)
    assert _schematic(client, 1)["schematic_node_id"] == 12


def test_move_and_rename_in_catalog_keep_schematic(client):
    # Покоління API показує з роками з коду вузла: «Classic 2017-2023».
    assert _schematic(client, 1)["generation"].startswith("Classic")
    assert 1 in _ids_for_subcategory(client, 10)

    res = client.post(
        "/categories/subcategories/11/move",
        json={"target_category_id": 2, "target_parent_id": 13},
    )
    assert res.status_code == 200, res.text
    moved = _schematic(client, 1)
    assert moved["schematic_node_id"] == 12
    assert moved["generation"].startswith("Highland") and moved["section"] == "КУЗОВ"
    assert 1 in _ids_for_subcategory(client, 13)
    assert 1 not in _ids_for_subcategory(client, 10)

    res = client.put(
        "/categories/subcategories/12",
        data={"name": "ПАНЕЛЬ ПЕРЕДНЬОГО БАМПЕРА", "parent_id": 11},
    )
    assert res.status_code == 200, res.text
    renamed = _schematic(client, 1)
    assert renamed["schematic_node_id"] == 12
    assert renamed["subsystem"] == "ПАНЕЛЬ ПЕРЕДНЬОГО БАМПЕРА"


def test_delete_subcategory_unbinds_then_manual_rebind(client):
    count = client.get("/categories/subcategories/15/schematics-count")
    assert count.status_code == 200 and count.json() == {"count": 1}
    branch = client.get("/categories/subcategories/11/schematics-count")
    assert branch.json() == {"count": 2}
    assert client.get("/categories/2/schematics-count").json() == {"count": 2}

    res = client.delete("/categories/subcategories/15")
    assert res.status_code == 200, res.text
    orphan = _schematic(client, 2)
    assert orphan["schematic_node_id"] is None
    assert 2 in _unassigned_ids(client)
    assert 1 not in _unassigned_ids(client)

    res = client.put("/schematics/2", json={"subcategory_id": 12, "tree_from_catalog": True})
    assert res.status_code == 200, res.text
    assert _schematic(client, 2)["schematic_node_id"] == 12
    assert 2 not in _unassigned_ids(client)
    # Дві схеми в одній підкатегорії, обидві без точок.
    assert {1, 2} <= _ids_for_subcategory(client, 12)
