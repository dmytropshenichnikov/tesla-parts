"""Список схем за розділом: новий рівень у каталозі між поколінням і розділом."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from main import app
from models import Schematic, SchematicModel, SchematicNode


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)
    model = SchematicModel(name="Model S")
    session.add(model)
    session.commit()

    def node(parent_id, name, code=None):
        item = SchematicNode(model_id=model.id, parent_id=parent_id, name=name, code=code)
        session.add(item)
        session.commit()
        return item

    gen = node(None, "Palladium", "2021-2025")
    extra = node(gen.id, "ТЕСТ ПЕРЕМІЩЕННЯ")
    body = node(extra.id, "КУЗОВ")
    leaf = node(body.id, "ПЕРЕДНІЙ БАМПЕР")
    # Текст після перенесення: розділ = верхній вузол під поколінням.
    session.add(Schematic(title="bumper", model="Model S", generation="Palladium",
                          section="ТЕСТ ПЕРЕМІЩЕННЯ", subsystem="ПЕРЕДНІЙ БАМПЕР",
                          image_url="", schematic_node_id=leaf.id))
    session.commit()

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_section_below_new_level_finds_schematic(client):
    res = client.get("/schematics", params={"model": "Model S", "section": "КУЗОВ"})
    assert res.status_code == 200
    assert [s["title"] for s in res.json()] == ["bumper"]


def test_section_and_subsystem_below_new_level(client):
    res = client.get("/schematics", params={"model": "Model S", "section": "КУЗОВ",
                                            "subsystem": "ПЕРЕДНІЙ БАМПЕР"})
    assert res.status_code == 200
    assert [s["title"] for s in res.json()] == ["bumper"]
