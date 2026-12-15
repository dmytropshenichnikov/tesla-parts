"""Звіт CSV: куди стане кожна схема при прив'язці до каталогу за id.

--dry-run на базі зі старим деревом схем - перевірка перед виходом версії.
Саму прив'язку робить перша перебудова дерева на старті бекенду.
  python migrate_schematic_catalog_link.py --dry-run --report /tmp/report.csv
"""
import argparse
import csv
import sys

from database import engine
from services.schematic_catalog_link import ensure_columns, link_schematics
from services.schematic_tree_sync import sync_schematic_tree


def main() -> int:
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    ap.add_argument("--rebind", action="store_true", help="перезаписати вже заповнені прив'язки")
    ap.add_argument("--report", default="schematic_catalog_link_report.csv")
    args = ap.parse_args()

    with engine.begin() as conn:
        if args.apply:
            ensure_columns(conn)
        res = link_schematics(conn, apply=args.apply, rebind=args.rebind, copy_photos=True)
        tree = sync_schematic_tree(conn) if args.apply else None

    report = res["report"]
    with open(args.report, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(report[0].keys()) if report else ["schematic_id"])
        w.writeheader()
        w.writerows(report)
    print(f"mode={'apply' if args.apply else 'dry-run'} schematics={res['schematics']} "
          f"to_bind={res['to_bind']} by_how={res['by_how']} unbound={res['unbound']}")
    print(f"schematic_image: subcategory={res['photo_sub']} category={res['photo_cat']} "
          f"conflicts={res['photo_conflicts']}")
    if tree:
        print(f"tree: {tree}")
    print(f"report: {args.report}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
