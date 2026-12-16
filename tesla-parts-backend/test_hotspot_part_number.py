"""Парт-номер точки при збереженні: підставляється лише спільний код варіантів."""

import json
from types import SimpleNamespace

import pytest
from sqlmodel import SQLModel, Session, create_engine
from sqlmodel.pool import StaticPool

from models import Product
from routers.schematics import _resolve_hotspot_part_number


@pytest.fixture()
def session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        for pid, code in (("lh", "600587400J"), ("rh", "600587500J"), ("lh2", "600587400J")):
            s.add(Product(id=pid, name=pid, category="Model S", priceUAH=1, image="",
                          description="", inStock=True, detail_number=code))
        s.commit()
        yield s


def _payload(part_number="", product_id=None, variant_ids=()):
    return SimpleNamespace(
        part_number=part_number,
        product_id=product_id,
        variants_json=json.dumps([{"product_id": pid} for pid in variant_ids]),
    )


def test_manual_code_kept(session):
    assert _resolve_hotspot_part_number(session, _payload("X-1", variant_ids=("lh", "rh"))) == "X-1"


def test_single_product_fills_code(session):
    assert _resolve_hotspot_part_number(session, _payload(variant_ids=("lh",))) == "600587400J"


def test_same_code_variants_fill_code(session):
    assert _resolve_hotspot_part_number(session, _payload(variant_ids=("lh", "lh2"))) == "600587400J"


def test_different_codes_stay_empty(session):
    assert _resolve_hotspot_part_number(session, _payload(variant_ids=("lh", "rh"))) == ""
