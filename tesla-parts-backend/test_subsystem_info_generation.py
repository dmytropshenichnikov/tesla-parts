"""Деталі вузла на сайті: однойменна підсистема в кількох поколіннях - товари свого покоління."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from main import app
from models import Product, Schematic, SchematicHotspot, SchematicModel, SchematicNode


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)
    for pid in ("classic-part", "palladium-part"):
        session.add(Product(id=pid, name=pid, category="Model S", priceUAH=1, image="",
                            description="", inStock=True))
    model = SchematicModel(name="Model S")
    session.add(model)
    session.commit()

    def node(parent_id, name, code=None):
        item = SchematicNode(model_id=model.id, parent_id=parent_id, name=name, code=code)
        session.add(item)
        session.commit()
        return item

    def bumper(generation, code, product_id, schemes):
        gen = node(None, generation, code)
        body = node(gen.id, "КУЗОВ")
        leaf = node(body.id, "ПЕРЕДНІЙ БАМПЕР")
        for i in range(schemes):
            sch = Schematic(title=f"{generation} {i}", model="Model S", generation=generation,
                            section="КУЗОВ", subsystem="ПЕРЕДНІЙ БАМПЕР", image_url="",
                            schematic_node_id=leaf.id)
            session.add(sch)
            session.commit()
            session.add(SchematicHotspot(schematic_id=sch.id, number=1, x=0, y=0, name="p",
                                         product_id=product_id))
            session.commit()

    bumper("Classic", "2012-2016", "classic-part", 1)
    # У Palladium схем більше - без покоління раніше вибирався саме він.
    bumper("Palladium", "2021-2025", "palladium-part", 2)

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    yield TestClient(app)
    app.dependency_overrides.clear()


def _ids(client, **params):
    res = client.get("/schematics/subsystem-info", params={"model": "Model S", "subsystem": "ПЕРЕДНІЙ БАМПЕР", **params})
    assert res.status_code == 200
    return res.json()["product_ids"]


def test_generation_picks_its_own_node(client):
    assert _ids(client, generation="Classic", section="КУЗОВ") == ["classic-part"]
    assert _ids(client, generation="Palladium", section="КУЗОВ") == ["palladium-part"]


def test_without_generation_keeps_old_choice(client):
    assert _ids(client) == ["palladium-part"]
