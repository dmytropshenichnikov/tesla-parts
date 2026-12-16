"""Меню схем за id вузлів: однойменні покоління й розділи не зливаються."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from main import app
from models import Schematic, SchematicModel, SchematicNode


@pytest.fixture()
def ctx():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)
    model = SchematicModel(name="Model 3")
    session.add(model)
    session.commit()

    def node(parent_id, name, code=None):
        item = SchematicNode(model_id=model.id, parent_id=parent_id, name=name, code=code)
        session.add(item)
        session.commit()
        return item

    def schematic(title, leaf, gen):
        session.add(Schematic(title=title, model="Model 3", generation=gen, section="КУЗОВ",
                              subsystem=leaf.name, image_url="", schematic_node_id=leaf.id))
        session.commit()

    # Два «Classic» з різними роками (покоління перенесене з іншої моделі)
    # і два «КУЗОВ» в одному поколінні (розділ перенесений з іншого покоління).
    new = node(None, "Classic", "2017-2023")
    old = node(None, "Classic", "2012-2016")
    body_new = node(new.id, "КУЗОВ")
    body_old = node(old.id, "КУЗОВ")
    body_moved = node(old.id, "КУЗОВ")
    leaf_new = node(body_new.id, "ПЕРЕДНІЙ БАМПЕР")
    leaf_old = node(body_old.id, "ПЕРЕДНІЙ БАМПЕР")
    leaf_moved = node(body_moved.id, "ЗАДНІЙ БАМПЕР")
    schematic("new-1", leaf_new, "Classic")
    schematic("new-2", leaf_new, "Classic")
    schematic("old", leaf_old, "Classic")
    schematic("moved", leaf_moved, "Classic")

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    yield TestClient(app), {
        "new": new.id, "old": old.id, "body_old": body_old.id,
        "body_moved": body_moved.id, "leaf_old": leaf_old.id,
    }
    app.dependency_overrides.clear()


def test_model_options_keep_both_classic(ctx):
    client, ids = ctx
    res = client.get("/schematics/model-options")
    assert res.status_code == 200
    option = next(o for o in res.json()["options"] if o["model"] == "Model 3")
    counts = {n["node_id"]: n["count"] for n in option["generation_nodes"]}
    assert counts == {ids["new"]: 2, ids["old"]: 2}


def test_list_by_generation_node(ctx):
    client, ids = ctx
    titles = {s["title"] for s in client.get("/schematics", params={"node_id": ids["new"]}).json()}
    assert titles == {"new-1", "new-2"}
    titles = {s["title"] for s in client.get("/schematics", params={"node_id": ids["old"]}).json()}
    assert titles == {"old", "moved"}


def test_sections_by_generation_node_keep_same_named_sections_apart(ctx):
    client, ids = ctx
    data = client.get("/schematics/sections", params={"generation_node_id": ids["old"]}).json()
    bodies = sorted((s["node_id"], s["count"]) for s in data["sections"] if s["section"] == "КУЗОВ")
    assert bodies == sorted([(ids["body_old"], 1), (ids["body_moved"], 1)])
    titles = {s["title"] for s in client.get("/schematics", params={"node_id": ids["body_moved"]}).json()}
    assert titles == {"moved"}


def test_subsystem_info_by_node(ctx):
    client, ids = ctx
    info = client.get("/schematics/subsystem-info", params={"node_id": ids["leaf_old"]}).json()
    assert info["schematic_node_id"] == ids["leaf_old"]


def test_schematic_menu_path(ctx):
    client, ids = ctx
    moved = next(s for s in client.get("/schematics", params={"node_id": ids["old"]}).json()
                 if s["title"] == "moved")
    path = client.get(f"/schematics/{moved['id']}").json()["menu_path"]
    assert path["generation_node_id"] == ids["old"]
    assert path["section_node_id"] == ids["body_moved"]
