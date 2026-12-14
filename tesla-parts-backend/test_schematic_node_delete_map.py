"""DELETE узла дерева схем при наличии строки в schematic_node_map.

Регрессия на прод (узлы 354/355): таблица карты создана миграцией
scripts/migrate_epc_tree.py, FK на schematic_nodes.id с NO ACTION.
delete_schematic_node обнулял только schematic.schematic_node_id и не
чистил карту, поэтому commit падал в 400 "Не вдалося видалити розділ
через зв'язані записи". Тест живет только в sqlite в памяти.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import Schematic, SchematicModel, SchematicNode


@pytest.fixture()
def env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)

    # Таблица как в scripts/migrate_epc_tree.py:112 - в models.py ее нет.
    session.execute(text(
        "CREATE TABLE schematic_node_map ("
        " shop_subcategory_id INTEGER PRIMARY KEY,"
        " schematic_node_id INTEGER NOT NULL REFERENCES schematic_nodes(id),"
        " schematic_model_id INTEGER NOT NULL REFERENCES schematic_models(id)"
        ")"
    ))
    session.commit()

    model = SchematicModel(name="TESTDELETE Model S")
    session.add(model)
    session.commit()

    def node(parent_id, name):
        item = SchematicNode(model_id=model.id, parent_id=parent_id, name=name)
        session.add(item)
        session.commit()
        return item

    target = node(None, "TESTDELETE-GEN")
    child = node(target.id, "TESTDELETE-SEC")
    neighbor = node(None, "TESTDELETE-NEIGHBOR")

    schematic = Schematic(
        title="TESTDELETE-схема",
        model="TESTDELETE Model S",
        generation="TESTDELETE-GEN",
        section="TESTDELETE-SEC",
        subsystem="TESTDELETE",
        image_url="",
        schematic_node_id=child.id,
    )
    session.add(schematic)
    session.commit()

    for shop_id, node_id in ((9001, target.id), (9002, child.id), (9003, neighbor.id)):
        session.execute(
            text(
                "INSERT INTO schematic_node_map"
                " (shop_subcategory_id, schematic_node_id, schematic_model_id)"
                " VALUES (:shop_id, :node_id, :model_id)"
            ),
            {"shop_id": shop_id, "node_id": node_id, "model_id": model.id},
        )
    session.commit()

    # Сессия на запрос - как в проде (get_session). Общая сессия с сидом
    # держать в identity map объекты схем, и bulk-update обнуления
    # перезаписывался бы при следующем flush того же Session.
    ids = {
        "target_id": target.id,
        "child_id": child.id,
        "neighbor_id": neighbor.id,
        "schematic_id": schematic.id,
    }
    session.expunge_all()
    session.close()

    def override_session():
        req_session = Session(engine)
        try:
            yield req_session
        finally:
            req_session.close()

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    try:
        yield {
            "client": TestClient(app),
            "session": Session(engine),
            **ids,
        }
    finally:
        app.dependency_overrides.clear()


def test_delete_node_with_map_rows_succeeds(env):
    session = env["session"]
    res = env["client"].delete(f"/schematics/tree/nodes/{env['target_id']}")
    assert res.status_code == 200
    assert res.json() == {"ok": True}

    # Узлы поддерева ушли, сосед не задет.
    assert session.get(SchematicNode, env["target_id"]) is None
    assert session.get(SchematicNode, env["child_id"]) is None
    assert session.get(SchematicNode, env["neighbor_id"]) is not None

    # Строки карты поддерева ушли, строка соседа осталась.
    rows = session.execute(text(
        "SELECT shop_subcategory_id, schematic_node_id FROM schematic_node_map"
        " ORDER BY shop_subcategory_id"
    )).all()
    assert [(r[0], r[1]) for r in rows] == [(9003, env["neighbor_id"])]

    # Схема не удалена, а ушла в "без категорії" (существующее обнуление цело).
    session.expire_all()
    raw = session.execute(text(
        "SELECT schematic_node_id FROM schematic WHERE id = :sid"
    ), {"sid": env["schematic_id"]}).scalar()
    assert raw is None
    kept = session.get(Schematic, env["schematic_id"])
    assert kept is not None
    assert kept.schematic_node_id is None
