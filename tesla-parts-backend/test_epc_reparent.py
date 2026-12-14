"""Перемещение узлов дерева схем (PUT /schematics/tree/nodes/{id}).

Сценарий заказчика: раздел верхнего уровня «КОМПОНЕНТИ ЗАКРИТТЯ» модели
Model S опустить под поколение Refresh. Покрываем: сентинел верхнего уровня
(parent_id=-1), защиту поколений от опускания под родителя, sort_order
в конец нового родителя и регрессию «без parent_id родитель не меняется».

Данные - только в sqlite в памяти, помечены префиксом TESTREPARENT-.
"""
import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import SchematicModel, SchematicNode
from routers.schematics import EPC_ROOT_PARENT_ID_SENTINEL


@pytest.fixture()
def env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)

    model_s = SchematicModel(name="TESTREPARENT Model S")
    model_x = SchematicModel(name="TESTREPARENT Model X")
    session.add_all([model_s, model_x])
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

    gen = node(model_s.id, "TESTREPARENT Refresh", code="2021 - 2025", sort_order=5)
    gen_open = node(model_s.id, "TESTREPARENT OpenGen", code="2025 - ...", sort_order=6)
    child_a = node(model_s.id, "TESTREPARENT child A", parent_id=gen.id, sort_order=10)
    child_b = node(model_s.id, "TESTREPARENT child B", parent_id=gen.id, sort_order=20)
    section = node(model_s.id, "TESTREPARENT SECTION", sort_order=3)
    nested_section = node(
        model_s.id, "TESTREPARENT NESTED", parent_id=gen.id, sort_order=7,
    )
    subsystem = node(
        model_s.id, "TESTREPARENT SUBSYSTEM", parent_id=section.id, sort_order=1,
    )
    foreign = node(model_x.id, "TESTREPARENT FOREIGN", sort_order=1)

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    client = TestClient(app)
    ids = {
        "model_s": model_s.id, "model_x": model_x.id,
        "gen": gen.id, "gen_open": gen_open.id,
        "child_a": child_a.id, "child_b": child_b.id,
        "section": section.id, "nested_section": nested_section.id,
        "subsystem": subsystem.id, "foreign": foreign.id,
    }
    yield client, session, ids


def _put(client, node_id, name, **extra):
    return client.put(
        f"/schematics/tree/nodes/{node_id}", data={"name": name, **extra},
    )


def _fresh(session, node_id):
    session.expire_all()
    return session.get(SchematicNode, node_id)


def test_top_level_section_moves_under_generation_ok_and_sort_last(env):
    client, session, ids = env
    res = _put(client, ids["section"], "TESTREPARENT SECTION", parent_id=ids["gen"])
    assert res.status_code == 200, res.text
    assert res.json()["parent_id"] == ids["gen"]
    moved = _fresh(session, ids["section"])
    assert moved.parent_id == ids["gen"]
    # max(sort_order соседей в gen: 10, 20, 7) + 1 = 21, а не старое 3
    assert moved.sort_order == 21


def test_nested_section_moves_to_root_by_sentinel(env):
    client, session, ids = env
    assert EPC_ROOT_PARENT_ID_SENTINEL == -1
    res = _put(
        client, ids["nested_section"], "TESTREPARENT NESTED",
        parent_id=EPC_ROOT_PARENT_ID_SENTINEL,
    )
    assert res.status_code == 200, res.text
    assert res.json()["parent_id"] is None
    moved = _fresh(session, ids["nested_section"])
    assert moved.parent_id is None
    # верхний уровень Model S без него: gen=5, gen_open=6, section=3 -> max+1 = 7
    assert moved.sort_order == 7


def test_generation_under_section_rejected(env):
    client, session, ids = env
    for gen_id, gen_name in (
        (ids["gen"], "TESTREPARENT Refresh"),
        (ids["gen_open"], "TESTREPARENT OpenGen"),  # открытый диапазон - тоже поколение
    ):
        res = _put(client, gen_id, gen_name, parent_id=ids["section"])
        assert res.status_code == 400, res.text
        assert "покоління" in res.json()["detail"]
        assert _fresh(session, gen_id).parent_id is None
    # поколение наверх по сентинелу (уже наверху) - no-op, не ошибка
    res = _put(client, ids["gen"], "TESTREPARENT Refresh", parent_id=-1)
    assert res.status_code == 200, res.text
    assert _fresh(session, ids["gen"]).parent_id is None
    assert _fresh(session, ids["gen"]).sort_order == 5


def test_move_into_own_descendant_and_self_rejected(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTREPARENT SECTION",
        parent_id=ids["subsystem"],
    )
    assert res.status_code == 400, res.text
    assert _fresh(session, ids["section"]).parent_id is None

    res = _put(
        client, ids["section"], "TESTREPARENT SECTION",
        parent_id=ids["section"],
    )
    assert res.status_code == 400, res.text
    assert _fresh(session, ids["section"]).parent_id is None


def test_move_to_foreign_model_node_rejected(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTREPARENT SECTION",
        parent_id=ids["foreign"],
    )
    assert res.status_code == 400, res.text
    assert _fresh(session, ids["section"]).parent_id is None


def test_without_parent_field_parent_unchanged_regression(env):
    client, session, ids = env
    # старое поведение редактирования имени: поле parent_id не прислали
    res = _put(client, ids["nested_section"], "TESTREPARENT NESTED RENAMED")
    assert res.status_code == 200, res.text
    node = _fresh(session, ids["nested_section"])
    assert node.parent_id == ids["gen"]
    assert node.name == "TESTREPARENT NESTED RENAMED"
    assert node.sort_order == 7

    res = _put(client, ids["section"], "TESTREPARENT SECTION RENAMED")
    assert res.status_code == 200, res.text
    node = _fresh(session, ids["section"])
    assert node.parent_id is None
    assert node.sort_order == 3


def test_explicit_sort_order_wins_on_move(env):
    client, session, ids = env
    res = _put(
        client, ids["section"], "TESTREPARENT SECTION",
        parent_id=ids["gen"], sort_order=99,
    )
    assert res.status_code == 200, res.text
    moved = _fresh(session, ids["section"])
    assert moved.parent_id == ids["gen"]
    assert moved.sort_order == 99
