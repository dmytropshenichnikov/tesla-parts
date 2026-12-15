from sqlmodel import SQLModel, create_engine, Session, select
from sqlalchemy import text, inspect
import os
from models import OrderItem, Product, Settings, User, SearchQueryLog, Schematic, SchematicHotspot # Import models
from auth import get_password_hash # Import password hashing utility

DATABASE_URL = os.environ.get("DATABASE_URL")

if DATABASE_URL:
    engine = create_engine(DATABASE_URL)
else:
    sqlite_file_name = "tesla_parts.db"
    base_dir = os.path.dirname(os.path.abspath(__file__))
    sqlite_path = os.path.join(base_dir, sqlite_file_name)
    sqlite_url = f"sqlite:///{sqlite_path}"
    connect_args = {"check_same_thread": False}
    engine = create_engine(sqlite_url, connect_args=connect_args)


def is_sqlite():
    return engine.url.drivername == "sqlite"

def create_db_and_tables():
    SQLModel.metadata.create_all(engine)
    
    # Run manual migrations for existing tables
    _ensure_category_sort_order_column()
    _ensure_subcategory_sort_order_column()
    _ensure_product_cross_number_column()
    _ensure_category_seo_columns()
    _ensure_product_sort_order_column()
    _ensure_product_subcategory_id_column()
    _ensure_product_created_at_column()
    _ensure_product_is_popular_column()
    _ensure_product_part_type_column()
    _ensure_product_search_keywords_column()
    _ensure_product_meta_columns()
    _ensure_product_slug_column()
    _ensure_product_detail_backfill()
    _ensure_order_note_column()
    _ensure_order_discount_columns()
    _ensure_order_item_detail_backfill()
    _ensure_schematic_catalog_columns()
    
    with Session(engine) as session:
        # Check if admin user exists, if not, create it
        admin_user = session.exec(select(User).where(User.username == "admin")).first()
        if not admin_user:
            hashed_password = get_password_hash("admin123") # Default password
            initial_admin_user = User(username="admin", hashed_password=hashed_password)
            session.add(initial_admin_user)
            session.commit()

def _ensure_schematic_catalog_columns():
    """Прив'язка схем до каталогу (catalog_subcategory_id) і фото для меню схем."""
    from sqlalchemy import inspect as sa_inspect
    with engine.begin() as conn:
        if not is_sqlite():
            from services.schematic_catalog_link import ensure_columns
            ensure_columns(conn)
            return
        insp = sa_inspect(conn)
        for table, column, ddl in (
            ("schematic", "catalog_subcategory_id", "INTEGER REFERENCES subcategory(id) ON DELETE SET NULL"),
            ("category", "schematic_image", "VARCHAR"),
            ("subcategory", "schematic_image", "VARCHAR"),
            ("schematic_models", "from_catalog", "BOOLEAN"),
        ):
            if insp.has_table(table) and column not in {c["name"] for c in insp.get_columns(table)}:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def get_session():
    with Session(engine) as session:
        yield session

def _ensure_category_sort_order_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("category")]
    if "sort_order" not in columns:
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE category ADD COLUMN sort_order INTEGER DEFAULT 0"))
            conn.commit()

def _ensure_product_cross_number_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "cross_number" not in columns:
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN cross_number VARCHAR"))
            conn.commit()

def _ensure_category_seo_columns():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("category")]
    with engine.connect() as conn:
        if "meta_title" not in columns:
            conn.execute(text("ALTER TABLE category ADD COLUMN meta_title VARCHAR"))
        if "meta_description" not in columns:
            conn.execute(text("ALTER TABLE category ADD COLUMN meta_description VARCHAR"))
        if "seo_text" not in columns:
            conn.execute(text("ALTER TABLE category ADD COLUMN seo_text TEXT"))
        conn.commit()

def _ensure_subcategory_sort_order_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("subcategory")]
    if "sort_order" not in columns:
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE subcategory ADD COLUMN sort_order INTEGER DEFAULT 0"))
            conn.commit()

def _ensure_product_sort_order_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "sort_order" not in columns:
        print("Adding 'sort_order' column to 'product' table...")
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN sort_order INTEGER DEFAULT 0"))
            conn.commit()

def _ensure_product_subcategory_id_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "subcategory_id" not in columns:
        print("Adding 'subcategory_id' column to 'product' table...")
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN subcategory_id INTEGER"))
            conn.commit()

def _ensure_product_created_at_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "created_at" not in columns:
        print("Adding 'created_at' column to 'product' table...")
        with engine.connect() as conn:
            # Different SQL for different DB types if needed, but SQLModel.metadata.create_all handles initial creation.
            # For migrations, we manually add it. Using a default timestamp for existing records.
            # SQLite and PostgreSQL both support this syntax for ADD COLUMN.
            if is_sqlite():
                conn.execute(text("ALTER TABLE product ADD COLUMN created_at DATETIME"))
            else:
                conn.execute(text("ALTER TABLE product ADD COLUMN created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP"))
            conn.commit()

            # For SQLite, we might need a manual update for existing records if default wasn't set correctly in ALTER
            if is_sqlite():
                 from datetime import datetime
                 current_time = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
                 with engine.connect() as conn2:
                     conn2.execute(text(f"UPDATE product SET created_at = '{current_time}' WHERE created_at IS NULL"))
                     conn2.commit()

def _ensure_product_is_popular_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "is_popular" not in columns:
        print("Adding 'is_popular' column to 'product' table...")
        with engine.connect() as conn:
            # PostgreSQL is strict about boolean types, while SQLite handles 0/1
            default_val = "0" if is_sqlite() else "FALSE"
            conn.execute(text(f"ALTER TABLE product ADD COLUMN is_popular BOOLEAN DEFAULT {default_val}"))
            conn.commit()
            
            # For existing records, ensure they are initialized correctly
            with engine.connect() as conn2:
                update_val = "0" if is_sqlite() else "FALSE"
                conn2.execute(text(f"UPDATE product SET is_popular = {update_val} WHERE is_popular IS NULL"))
                conn2.commit()

def _ensure_order_note_column():
    inspector = inspect(engine)
    # The table name is "order", which is a reserved word. 
    # inspect.get_columns("order") should work fine.
    columns = [c["name"] for c in inspector.get_columns("order")]
    if "note" not in columns:
        print("Adding 'note' column to 'order' table...")
        with engine.connect() as conn:
            # Use double quotes for the table name "order"
            conn.execute(text('ALTER TABLE "order" ADD COLUMN note VARCHAR'))
            conn.commit()

def _ensure_product_part_type_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "part_type" not in columns:
        print("Adding 'part_type' column to 'product' table...")
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN part_type VARCHAR"))
            conn.commit()

def _ensure_product_search_keywords_column():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "search_keywords" not in columns:
        print("Adding 'search_keywords' column to 'product' table...")
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN search_keywords VARCHAR"))
            conn.commit()

def _ensure_product_meta_columns():
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    with engine.connect() as conn:
        if "meta_title" not in columns:
            print("Adding 'meta_title' column to 'product' table...")
            conn.execute(text("ALTER TABLE product ADD COLUMN meta_title VARCHAR"))
        if "meta_description" not in columns:
            print("Adding 'meta_description' column to 'product' table...")
            conn.execute(text("ALTER TABLE product ADD COLUMN meta_description VARCHAR"))
        conn.commit()


def _ensure_product_slug_column():
    """Додає product.slug, заповнює його для наявних товарів і ставить unique-індекс.

    Ідемпотентно: на кожному старті перевіряє колонку/індекс і догенеровує slug
    лише для товарів, де він порожній (наприклад, після імпорту).
    """
    from services.product_slug import build_slug

    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("product")]
    if "slug" not in columns:
        print("Adding 'slug' column to 'product' table...")
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE product ADD COLUMN slug VARCHAR"))
            conn.commit()

    with Session(engine) as session:
        products = session.exec(select(Product).order_by(Product.id)).all()
        taken = {p.slug for p in products if p.slug}
        changed = 0
        for product in products:
            if product.slug:
                continue
            product.slug = build_slug(
                product.name,
                product.detail_number,
                product.id,
                taken,
            )
            taken.add(product.slug)
            session.add(product)
            changed += 1
        if changed:
            session.commit()
            print(f"Backfilled slug for {changed} products")

    index_names = {idx["name"] for idx in inspect(engine).get_indexes("product")}
    if "ix_product_slug" not in index_names:
        with engine.connect() as conn:
            conn.execute(text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_product_slug ON product (slug)"
            ))
            conn.commit()


def _ensure_order_discount_columns():
    """Додає order.promocode та order.discount_usd (для знижки у сповіщенні)."""
    inspector = inspect(engine)
    columns = [c["name"] for c in inspector.get_columns("order")]
    for name, sql_type in (("promocode", "VARCHAR"), ("discount_usd", "FLOAT")):
        if name in columns:
            continue
        print(f"Adding '{name}' column to 'order' table...")
        with engine.connect() as conn:
            conn.execute(text(f'ALTER TABLE "order" ADD COLUMN {name} {sql_type}'))
            conn.commit()


def _ensure_product_detail_backfill():
    """Підхоплює артикул із початку назви, якщо поле порожнє.

    Таке трапляється з новими товарами: адмін пише «118841100F - Кулак…» у назву,
    а поле «Артикул» лишає порожнім — і тоді в Telegram-сповіщенні замовлення
    з'являлось «N/A», а в розмітці не було sku/mpn.
    """
    from services.part_numbers import extract_from_name

    with Session(engine) as session:
        products = session.exec(
            select(Product).where((Product.detail_number.is_(None)) | (Product.detail_number == ""))
        ).all()
        changed = 0
        for product in products:
            code = extract_from_name(product.name)
            if not code:
                continue
            product.detail_number = code
            session.add(product)
            changed += 1
        if changed:
            session.commit()
            print(f"Backfilled detail_number for {changed} products")


def _ensure_order_item_detail_backfill():
    """Дозаповнює артикул у вже створених позиціях замовлень.

    Історичні замовлення, оформлені поки артикул у товарі був порожній,
    показували «N/A» — тепер підхоплюємо з товару в БД або з назви.
    """
    from services.part_numbers import extract_from_name

    with Session(engine) as session:
        items = session.exec(
            select(OrderItem).where(
                (OrderItem.product_detail_number.is_(None))
                | (OrderItem.product_detail_number == "")
            )
        ).all()
        changed = 0
        for item in items:
            value = None
            if item.product_id:
                product = session.get(Product, item.product_id)
                if product and (product.detail_number or "").strip():
                    value = product.detail_number.strip()
            if not value:
                value = extract_from_name(item.product_name)
            if not value:
                continue
            item.product_detail_number = value
            session.add(item)
            changed += 1
        if changed:
            session.commit()
            print(f"Backfilled detail_number for {changed} order items")
