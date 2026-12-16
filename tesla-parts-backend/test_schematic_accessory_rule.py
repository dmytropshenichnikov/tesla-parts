"""Аксесуари - за тим самим правилом, що й моделі: роки в code - покоління."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import SchematicModel, SchematicNode


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)

    def model_with(name, roots):
        model = SchematicModel(name=name)
        session.add(model)
        session.commit()
        for root_name, code in roots:
            session.add(SchematicNode(model_id=model.id, parent_id=None, name=root_name, code=code))
        session.commit()

    model_with("Аксесуари", [("АДАПТЕРИ", "2020 - ..."), ("ІНШІ АКСЕСУАРИ", None)])
    model_with("Аксесуари для салону", [("КИЛИМКИ", None), ("ЧОХЛИ", None)])

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    yield TestClient(app)
    app.dependency_overrides.clear()


def _options(client):
    res = client.get("/schematics/model-options")
    assert res.status_code == 200
    return {o["category"]: o for o in res.json()["options"]}


def test_accessory_with_years_gets_generation(client):
    option = _options(client)["Аксесуари"]
    assert option["is_accessory"] is False
    assert option["generations"] == ["АДАПТЕРИ"]
    assert [g["code"] for g in option["generation_nodes"]] == ["2020 - ..."]
    assert option["pinned_generation"] is False


def test_accessory_without_years_has_no_placeholder_generation(client):
    option = _options(client)["Аксесуари для салону"]
    assert option["generation_nodes"] == []
    assert "Універсальні" not in option["generations"]
