"""Кросс-модельный перенос узлов дерева схем (PUT /schematics/tree/nodes/{id}).

Расширение замороженного контракта: необязательный Form target_model_id.
Нет поля или равен текущей модели - старое поведение внутри модели.
Другая модель - перенос всего поддерева: model_id поддерева меняется,
схемы поддерева получают schematic_model_id целевой модели и
subcategory_id=None, строки schematic_node_map по поддереву удаляются,
sort_order корня переноса - в конец целевого родителя (явный выигрывает),
внутренняя структура поддерева не меняется. Узел-поколение между
моделями запрещен полностью. Данные - только sqlite в памяти,
помечены префиксом TESTXM-.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import Category, Schematic, SchematicModel, SchematicNode, Subcategory


@pytest.fixture()
def env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)

    # Таблица карты как в scripts/migrate_epc_tree.py - в models.py ее нет.
    session.execute(text(
        "CREATE TABLE schematic_node_map ("
        " shop_subcategory_id INTEGER PRIMARY KEY,"
        " schematic_node_id INTEGER NOT NULL REFERENCES schematic_nodes(id),"
        " schematic_model_id INTEGER NOT NULL REFERENCES schematic_models(id)"
        ")"
    ))
    session.commit()

    model_s = SchematicModel(name="TESTXM Model S")
    model_3 = SchematicModel(name="TESTXM Model 3")
    session.add_all([model_s, model_3])
    session.commit()

    category = Category(name="TESTXM Cat")
    session.add(category)
    session.commit()
    subcategory = Subcategory(name="TESTXM Sub", category_id=category.id)
    session.add(subcategory)
    session.commit()

    def node(model_id, name, code=None, parent_id=None, sort_order=0):
        item = SchematicNode(
            model_id=model_id, name=name, code=code,
            parent_id=parent_id, sort_order=sort_order,
        )
        session.add(item)
        session.commit()
        session.refresh(item)
        return item

    gen_s = node(model_s.id, "TESTXM GenS", code="2021 - 2025", sort_order=5)
    section = node(model_s.id, "TESTXMSEC", sort_order=3)
    child = node(model_s.id, "TESTXM CHILD", parent_id=section.id, sort_order=7)

    gen_3 = node(model_3.id, "TESTXM Gen3", code="2024 - ...", sort_order=5)
    gen_3_child = node(model_3.id, "TESTXM GEN3 CHILD", parent_id=gen_3.id, sort_order=7)
    root_3_a = node(model_3.id, "TESTXM ROOT A", sort_order=10)
    root_3_b = node(model_3.id, "TESTXM ROOT B", sort_order=20)

    schematic = Schematic(
        title="TESTXM-схема",
        model="TESTXM Model S",
        generation="",
        section="TESTXMSEC",
        subsystem="TESTXM CHILD",
        image_url="",
        schematic_node_id=child.id,
        schematic_model_id=model_s.id,
        subcategory_id=subcategory.id,
    )
    session.add(schematic)
    session.commit()
    session.refresh(schematic)

    for shop_id, map_node_id, map_model_id in (
        (9101, section.id, model_s.id),
        (9102, child.id, model_s.id),
        (9103, root_3_a.id, model_3.id),
    ):
        session.execute(
            text(
                "INSERT INTO schematic_node_map"
                " (shop_subcategory_id, schematic_node_id, schematic_model_id)"
                " VALUES (:shop_id, :node_id, :model_id)"
            ),
            {"shop_id": shop_id, "node_id": map_node_id, "model_id": map_model_id},
        )
    session.commit()

    ids = {
        "model_s": model_s.id, "model_3": model_3.id,
        "gen_s": gen_s.id, "section": section.id, "child": child.id,
        "gen_3": gen_3.id, "gen_3_child": gen_3_child.id,
        "root_3_a": root_3_a.id, "root_3_b": root_3_b.id,
        "schematic": schematic.id, "subcategory": subcategory.id,
    }
    session.expunge_all()
    session.close()

    # Сессия на запрос - как в проде (get_session), чтобы bulk-update схем
    # не перезаписывался identity map общей сессии.
    def override_session():
        req_session = Session(engine)
        try:
            yield req_session
        finally:
            req_session.close()

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    try:
        yield TestClient(app), Session(engine), ids
    finally:
        app.dependency_overrides.clear()


def _put(client, node_id, name, **extra):
    return client.put(
        f"/schematics/tree/nodes/{node_id}", data={"name": name, **extra},
    )


def _fresh(session, node_id):
    session.expire_all()
    return session.get(SchematicNode, node_id)


def _map_rows(session):
    session.expire_all()
    rows = session.execute(text(
        "SELECT shop_subcategory_id, schematic_node_id FROM schematic_node_map"
        " ORDER BY shop_subcategory_id"
    )).all()
    return [(r[0], r[1]) for r in rows]


def test_cross_to_root_of_target_model(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=-1, target_model_id=ids["model_3"],
    )
    assert res.status_code == 200, res.text
    assert res.json()["parent_id"] is None

    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_3"]
    assert moved.parent_id is None
    # Корень целевой модели: gen_3=5, root_a=10, root_b=20 -> max+1 = 21.
    assert moved.sort_order == 21

    # Внутренняя структура поддерева без изменений, только model_id.
    child = _fresh(session, ids["child"])
    assert child.model_id == ids["model_3"]
    assert child.parent_id == ids["section"]
    assert child.sort_order == 7

    # Схема поддерева: модель новая, привязка магазина сброшена.
    session.expire_all()
    schematic = session.get(Schematic, ids["schematic"])
    assert schematic.schematic_model_id == ids["model_3"]
    assert schematic.subcategory_id is None
    assert schematic.schematic_node_id == ids["child"]

    # Строки карты по поддереву удалены, чужая строка на месте.
    assert _map_rows(session) == [(9103, ids["root_3_a"])]


def test_cross_under_generation_of_target_ok(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=ids["gen_3"], target_model_id=ids["model_3"],
    )
    assert res.status_code == 200, res.text
    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_3"]
    assert moved.parent_id == ids["gen_3"]
    # Дети gen_3: gen_3_child=7 -> max+1 = 8.
    assert moved.sort_order == 8
    assert _fresh(session, ids["child"]).model_id == ids["model_3"]


def test_cross_explicit_sort_order_wins(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=-1, target_model_id=ids["model_3"], sort_order=99,
    )
    assert res.status_code == 200, res.text
    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_3"]
    assert moved.sort_order == 99


def test_cross_generation_node_forbidden(env):
    client, session, ids = env
    res = _put(
        client, ids["gen_s"], "TESTXM GenS",
        parent_id=-1, target_model_id=ids["model_3"],
    )
    assert res.status_code == 400, res.text
    assert "покоління" in res.json()["detail"]
    gen = _fresh(session, ids["gen_s"])
    assert gen.model_id == ids["model_s"]
    assert gen.parent_id is None


def test_cross_descendant_as_target_forbidden(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=ids["child"], target_model_id=ids["model_3"],
    )
    assert res.status_code == 400, res.text
    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_s"]
    assert moved.parent_id is None


def test_cross_parent_of_other_model_forbidden(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=ids["gen_s"], target_model_id=ids["model_3"],
    )
    assert res.status_code == 400, res.text
    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_s"]
    assert moved.parent_id is None


def test_cross_duplicate_name_at_target_parent_forbidden(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "  testxm   root a ",
        parent_id=-1, target_model_id=ids["model_3"],
    )
    assert res.status_code == 400, res.text
    assert "TESTXM ROOT A" in res.json()["detail"]
    # Ничего не изменилось.
    moved = _fresh(session, ids["section"])
    assert moved.name == "TESTXMSEC"
    assert moved.model_id == ids["model_s"]
    assert moved.parent_id is None
    session.expire_all()
    schematic = session.get(Schematic, ids["schematic"])
    assert schematic.subcategory_id == ids["subcategory"]
    assert schematic.schematic_model_id == ids["model_s"]
    assert _map_rows(session) == [
        (9101, ids["section"]), (9102, ids["child"]), (9103, ids["root_3_a"]),
    ]


def test_cross_unknown_target_model_forbidden(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=-1, target_model_id=999999,
    )
    assert res.status_code == 400, res.text
    assert _fresh(session, ids["section"]).model_id == ids["model_s"]


def test_same_model_target_id_behaves_as_before(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTXMSEC",
        parent_id=ids["gen_s"], target_model_id=ids["model_s"],
    )
    assert res.status_code == 200, res.text
    moved = _fresh(session, ids["section"])
    assert moved.model_id == ids["model_s"]
    assert moved.parent_id == ids["gen_s"]
    # Без кросс-переноса схемы и карта не тронуты.
    session.expire_all()
    schematic = session.get(Schematic, ids["schematic"])
    assert schematic.schematic_model_id == ids["model_s"]
    assert schematic.subcategory_id == ids["subcategory"]
    assert _map_rows(session) == [
        (9101, ids["section"]), (9102, ids["child"]), (9103, ids["root_3_a"]),
    ]
