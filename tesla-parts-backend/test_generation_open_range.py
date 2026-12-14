"""Единое правило поколения с открытым концом (EPC, 2026-12-12).

Поколение = код начинается с года 19xx/20xx, за годом следует дефис
или многоточие. Открытый конец допустим ("2024-", "2025 -",
"2025 - ...", "2025...") и трактуется как 9999. Одиночный год без
дефиса и многоточия ("2025", "1111", "39") поколением НЕ считается.

Живая фикстура: продовый узел Model X name=TEST code="2025 - ..."
должен считаться поколением везде, где соседний "2024-" считается.
"""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from database import get_session
from dependencies import get_current_admin
from main import app
from models import Schematic, SchematicModel, SchematicNode
from routers.schematics import (
    _generation_canonical,
    _generation_code_from_name,
    _generation_year_range,
    _is_generation_code,
    _is_generation_subcategory,
    _year_range_end,
    _year_range_start,
)

# (code, is_generation, year_start, year_end, code_from_name, canonical)
TABLE = [
    ("2015 - 2021", True, 2015, 2021, "2015-2021", "classic"),
    ("2024-", True, 2024, 9999, "2024-", "classic"),
    ("2025 -", True, 2025, 9999, "2025-", "classic"),
    ("2025-...", True, 2025, 9999, "2025-...", "classic"),
    ("2025-. ..", True, 2025, 9999, "2025-...", "classic"),
    ("2025 - ...", True, 2025, 9999, "2025-...", "classic"),
    ("2025...", True, 2025, 9999, "2025...", "classic"),
    ("2027-2030", True, 2027, 2030, "2027-2030", "classic"),
    ("2027...", True, 2027, 9999, "2027...", "classic"),
    ("2025", False, None, None, None, "CLASSIC 2025"),
    ("1111", False, None, None, None, "CLASSIC 1111"),
    ("39", False, None, None, None, "CLASSIC 39"),
]


@pytest.mark.parametrize(
    "code,is_gen,start,end,from_name,canonical", TABLE
)
def test_generation_code_table(code, is_gen, start, end, from_name, canonical):
    assert _is_generation_code(code) is is_gen
    assert _year_range_start(code) == start
    assert _year_range_end(code) == end
    assert _generation_year_range(code) == (start, end)
    node = SimpleNamespace(parent_id=None, code=code, name="TEST")
    assert _is_generation_subcategory(node) is is_gen
    assert _generation_code_from_name("Classic " + code) == from_name
    assert _generation_canonical("Classic " + code) == canonical


def test_open_range_end_is_far_future_not_nan():
    for code in ("2024-", "2025 -", "2025-...", "2025 - ...", "2025..."):
        assert _year_range_end(code) == 9999


def test_single_year_is_not_generation_documented_semantics():
    # Действующая семантика сохранена сознательно: одиночный год без
    # дефиса и многоточия не образует периода.
    assert _is_generation_code("2025") is False
    assert _generation_year_range("2025") == (None, None)


@pytest.fixture(scope="module")
def client_and_ids():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    session = Session(engine)

    modelx = SchematicModel(name="Model X")
    session.add(modelx)
    session.commit()

    def node(parent_id, name, code=None):
        item = SchematicNode(model_id=modelx.id, parent_id=parent_id, name=name, code=code)
        session.add(item)
        session.commit()
        return item

    classic = node(None, "Classic", "2015 - 2021")
    node(None, "Palladiym", "2021 - 2025")
    # Живой продовый узел: код с пробелами и тремя точками буквально.
    test_gen = node(None, "TEST", "2025 - ...")
    test_sec = node(test_gen.id, "КУЗОВ")
    test_sub = node(test_sec.id, "ПЕРЕДНЯ РЕШІТКА")

    sch = Schematic(
        title="TEST20261212-ModelX TEST",
        model="Model X",
        generation="TEST",
        section="КУЗОВ",
        subsystem="ПЕРЕДНЯ РЕШІТКА",
        image_url="",
        schematic_node_id=test_sub.id,
    )
    session.add(sch)
    session.commit()

    def override_session():
        yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_current_admin] = lambda: {"sub": "test"}
    client = TestClient(app)
    yield client, {"model_id": modelx.id, "classic": classic.id, "test_gen": test_gen.id}
    app.dependency_overrides.clear()


def test_model_options_counts_open_range_test_as_generation(client_and_ids):
    client, ids = client_and_ids
    res = client.get("/schematics/model-options")
    assert res.status_code == 200
    options = {o["model"]: o for o in res.json()["options"]}
    model_x = options["Model X"]
    assert model_x["generations"] == ["Classic", "Palladiym", "TEST"]
    by_name = {g["name"]: g for g in model_x["generation_nodes"]}
    assert by_name["TEST"]["code"] == "2025 - ..."
    assert by_name["TEST"]["year_start"] == 2025
    assert by_name["TEST"]["year_end"] == 9999
    assert by_name["TEST"]["count"] == 1


def test_section_options_strict_for_test_generation(client_and_ids):
    client, ids = client_and_ids
    res = client.get(
        "/schematics/section-options",
        params={"category_id": ids["model_id"], "generation": "TEST"},
    )
    assert res.status_code == 200
    data = res.json()
    assert "TEST" in data["generations"]
    assert [s["section"] for s in data["sections"]] == ["КУЗОВ"]
    assert data["sections"][0]["subsystems"] == ["ПЕРЕДНЯ РЕШІТКА"]


def test_sections_grouping_for_test_generation(client_and_ids):
    client, ids = client_and_ids
    res = client.get(
        "/schematics/sections", params={"model": "Model X", "generation": "TEST"}
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert [s["section"] for s in data["sections"]] == ["КУЗОВ"]
    assert data["total"] == 1
