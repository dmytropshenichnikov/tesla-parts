"""Прив'язка схем до вузла каталогу: schematic.subcategory_id.

Маппінг детермінований (без вгадувань):
  category(model) -> вузол покоління (root за generation) -> section (level 2)
  -> subsystem (level 3) за нормалізованою назвою.
Рівно один збіг - записуємо id. 0 або >1 - NULL.

Запуск (у контейнері backend):
  python migrate_schematic_subcategory.py --dry-run
  python migrate_schematic_subcategory.py --apply
"""
import argparse
import re
from collections import Counter
from typing import Optional

from sqlalchemy import text
from sqlmodel import Session, select

from database import engine
from models import Category, Schematic, Subcategory

BASE_GENERATIONS = {"СТАНДАРТНА", "СТАНДАРТНЕ", "STANDARD", "CLASSIC", "BASE", "БАЗОВА", "DEFAULT"}


def norm(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).upper()


def is_base(generation: Optional[str]) -> bool:
    return norm(generation) in BASE_GENERATIONS


def ensure_column() -> None:
    with engine.begin() as conn:
        conn.execute(text(
            "ALTER TABLE schematic ADD COLUMN IF NOT EXISTS subcategory_id integer "
            "REFERENCES subcategory(id) ON DELETE SET NULL"
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_schematic_subcategory_id "
            "ON schematic (subcategory_id)"
        ))


def match(session: Session, row: Schematic) -> Optional[int]:
    category = next(
        (c for c in session.exec(select(Category)).all() if norm(c.name) == norm(row.model)),
        None,
    )
    if category is None:
        return None
    roots = session.exec(
        select(Subcategory)
        .where(Subcategory.category_id == category.id, Subcategory.parent_id.is_(None))
        .order_by(Subcategory.id)
    ).all()
    wanted = "CLASSIC" if is_base(row.generation) else norm(row.generation)
    branch = None
    for root in roots:
        key = norm(root.name)
        if wanted and (wanted == key or wanted in key or key in wanted):
            branch = root
            break
    if branch is not None:
        candidates = session.exec(
            select(Subcategory).where(Subcategory.parent_id == branch.id)
        ).all()
    elif wanted in ("", "CLASSIC") or row.generation == "":
        # Немає рівня поколінь (Model S/X): розділи лежать у корені категорії.
        candidates = roots
    else:
        return None
    sections = [
        node for node in candidates if norm(node.name) == norm(row.section)
    ]
    if len(sections) != 1:
        return None
    children = session.exec(
        select(Subcategory).where(Subcategory.parent_id == sections[0].id)
    ).all()
    if not (row.subsystem or "").strip():
        # Розділ без підсистем (КОЛЕСА, ДИНАМІКИ): повний шлях - сам розділ.
        # Якщо діти є, шлях неповний - не вгадуємо (NULL = кошик).
        return None if children else sections[0].id
    subsystems = [
        node for node in children if norm(node.name) == norm(row.subsystem)
    ]
    if len(subsystems) != 1:
        return None
    return subsystems[0].id


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not (args.dry_run or args.apply):
        parser.error("вкажи --dry-run або --apply")

    if args.apply:
        ensure_column()

    stats = Counter()
    with Session(engine) as session:
        rows = session.exec(select(Schematic).order_by(Schematic.id)).all()
        for row in rows:
            target = match(session, row)
            if target is None:
                stats["null"] += 1
                row.subcategory_id = None
                print(f"NULL  #{row.id} {row.model}/{row.generation} | {row.section} | {row.subsystem}")
            else:
                stats["assigned"] += 1
                row.subcategory_id = target
                if args.apply:
                    print(f"SET   #{row.id} -> {target}")
            if args.apply:
                session.add(row)
        if args.apply:
            session.commit()

    print("\nРазом:", dict(stats), "з", len(rows))
    if args.dry_run:
        print("DRY-RUN: зміни не збережені")


if __name__ == "__main__":
    main()
