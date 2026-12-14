"""rotation_deg у схеми та photo_placement у вузла дерева схем.

Ідемпотентно: колонки додаються лише якщо бракує (inspect), старі рядки
отримують дефолти (0 / 'left'), наявні коректні значення не чіпаються.
-90 у rotation_deg нормалізується в 270 (як при збереженні через API).

Запуск (у контейнері backend на проді):
  python migrate_schematic_rotation_placement.py
"""
from sqlalchemy import inspect, text
from sqlmodel import Session

from database import engine

PLACEMENTS = ("photo", "none", "left", "right", "top", "bottom")


def _ensure_column(conn, table, column, ddl):
    tables = inspect(conn).get_table_names()
    if table not in tables:
        print(f"SKIP {table}: таблиці немає")
        return
    columns = {c["name"] for c in inspect(conn).get_columns(table)}
    if column in columns:
        print(f"OK {table}.{column} already exists")
        return
    conn.execute(text(ddl))
    print(f"ADD {table}.{column}")


def migrate():
    with engine.begin() as conn:
        _ensure_column(
            conn,
            "schematic",
            "rotation_deg",
            "ALTER TABLE schematic ADD COLUMN rotation_deg INTEGER NOT NULL DEFAULT 0",
        )
        _ensure_column(
            conn,
            "schematic_nodes",
            "photo_placement",
            "ALTER TABLE schematic_nodes ADD COLUMN photo_placement VARCHAR NOT NULL DEFAULT 'left'",
        )
        # -90 -> 270; NULL/мусор -> 0. Коректні значення не чіпаємо.
        conn.execute(text("UPDATE schematic SET rotation_deg = 270 WHERE rotation_deg = -90"))
        conn.execute(text(
            "UPDATE schematic SET rotation_deg = 0 "
            "WHERE rotation_deg IS NULL OR rotation_deg NOT IN (0, 90, 180, 270)"
        ))
        valid = ", ".join(f"'{p}'" for p in PLACEMENTS)
        conn.execute(text(
            "UPDATE schematic_nodes SET photo_placement = 'left' "
            f"WHERE photo_placement IS NULL OR photo_placement NOT IN ({valid})"
        ))
    with Session(engine) as session:
        rot = session.exec(text("SELECT rotation_deg, count(*) FROM schematic GROUP BY rotation_deg")).all()
        place = session.exec(text("SELECT photo_placement, count(*) FROM schematic_nodes GROUP BY photo_placement")).all()
    print("rotation_deg:", rot)
    print("photo_placement:", place)
    print("MIGRATION_DONE")


if __name__ == "__main__":
    migrate()
