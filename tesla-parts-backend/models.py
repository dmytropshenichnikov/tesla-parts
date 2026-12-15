from typing import Optional, List
from sqlmodel import Field, SQLModel, Relationship
from sqlalchemy import Column, ForeignKey, String, DateTime
from datetime import datetime
from zoneinfo import ZoneInfo

def get_kyiv_time():
    return datetime.now(ZoneInfo("Europe/Kyiv")).replace(tzinfo=None)


def naive_created_at(*, index: bool = False):
    """Naive wall-clock (Київ) — як усі created_at-колонки в БД.

    sqlmodel ≥0.0.24 мапить `datetime` на aware UTCDateTime і падає на naive
    значеннях («Datetime values must have timezone information»), ламаючи ВСІ
    записи. Явна naive-колонка повертає стару поведінку один в один.
    """
    return Field(sa_column=Column(DateTime(timezone=False), default=get_kyiv_time, nullable=False, index=index))


def naive_nullable_dt():
    return Field(sa_column=Column(DateTime(timezone=False), nullable=True, default=None))

class Category(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    image: Optional[str] = None
    sort_order: int = Field(default=0, index=True)
    # Чи показувати категорію в розділі «Схеми запчастин (EPC)» — і в магазині,
    # і в адмінці. Так «Аксесуари» можна сховати, а нову модель (Cybertruck)
    # лишити видимою. Керується перемикачем у «Категоріях».
    show_in_schematics: bool = Field(default=True, index=True)
    # Своє фото картки в меню «Схеми». Порожньо - береться image каталогу.
    schematic_image: Optional[str] = None
    meta_title: Optional[str] = None
    meta_description: Optional[str] = None
    # текст під товарами на сторінці категорії (для пошуку)
    seo_text: Optional[str] = None
    
    subcategories: List["Subcategory"] = Relationship(back_populates="category")

class ProductSubcategoryLink(SQLModel, table=True):
    product_id: str = Field(foreign_key="product.id", primary_key=True)
    subcategory_id: int = Field(foreign_key="subcategory.id", primary_key=True)


class Subcategory(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    code: Optional[str] = None
    image: Optional[str] = None
    # Своє фото картки в меню «Схеми». Порожньо - береться image каталогу.
    schematic_image: Optional[str] = None
    category_id: int = Field(foreign_key="category.id")
    parent_id: Optional[int] = Field(default=None, foreign_key="subcategory.id")
    sort_order: int = Field(default=0, index=True)
    
    category: Category = Relationship(back_populates="subcategories")
    parent: Optional["Subcategory"] = Relationship(back_populates="children", sa_relationship_kwargs={"remote_side": "Subcategory.id"})
    children: List["Subcategory"] = Relationship(back_populates="parent")
    products: List["Product"] = Relationship(back_populates="subcategory")
    linked_products: List["Product"] = Relationship(
        back_populates="linked_subcategories",
        link_model=ProductSubcategoryLink,
    )

class ProductSlugAlias(SQLModel, table=True):
    """Старі адреси товару після виправлення slug.

    /product/<old_slug> -> 301 на актуальний slug, щоб уже проіндексовані
    сторінки й зовнішні посилання не втрачали вагу.
    """

    old_slug: str = Field(primary_key=True)
    product_id: str = Field(foreign_key="product.id", index=True)
    created_at: datetime = naive_created_at()


class Product(SQLModel, table=True):
    id: str = Field(primary_key=True)
    # Людиночитаний URL: /product/<slug>. Генерується один раз, не змінюється
    # при редагуванні назви, щоб не ламати індексацію Google.
    slug: Optional[str] = Field(
        default=None,
        sa_column=Column(String, unique=True, index=True, nullable=True),
    )
    name: str
    category: str # Deprecated, keeping for backward compatibility
    subcategory_id: Optional[int] = Field(default=None, foreign_key="subcategory.id")
    priceUAH: float
    priceUSD: float = Field(default=0.0)
    image: str
    description: str
    inStock: bool
    sort_order: int = Field(default=0, index=True)
    detail_number: Optional[str] = None
    cross_number: Optional[str] = None # Made optional
    search_keywords: Optional[str] = None # Hidden synonyms/keywords for search
    meta_title: Optional[str] = None
    meta_description: Optional[str] = None
    is_popular: bool = Field(default=False, index=True)
    part_type: Optional[str] = Field(default=None, index=True) # 'original', 'analog', or None (auto)
    # Скільки штук у комплекті (фільтри, ключ-карти тощо). Показуємо в
    # характеристиках картки; порожньо - рядок не виводимо.
    pack_quantity: Optional[int] = None
    created_at: datetime = naive_created_at()
    
    subcategory: Optional[Subcategory] = Relationship(back_populates="products")
    linked_subcategories: List[Subcategory] = Relationship(
        back_populates="linked_products",
        link_model=ProductSubcategoryLink,
    )
    images: List["ProductImage"] = Relationship(back_populates="product", sa_relationship_kwargs={"cascade": "all, delete-orphan"})

class ProductImage(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    product_id: str = Field(foreign_key="product.id")
    url: str
    
    product: Product = Relationship(back_populates="images")

class Order(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    customer_first_name: str
    customer_last_name: str
    customer_phone: str
    delivery_city: str
    delivery_branch: str
    payment_method: str
    totalUSD: float
    created_at: datetime = naive_created_at()
    status: str = Field(default="new")
    ttn: Optional[str] = None # Added TTN field
    note: Optional[str] = None # Added note field
    customer_id: Optional[int] = Field(default=None, foreign_key="customer.id")
    # Знижка: зберігаємо, щоб показати її в Telegram-сповіщенні та в адмінці
    # (раніше знижка була лише у фінальній сумі — з неї неможливо було
    # зрозуміти, що людині взагалі щось відступили).
    promocode: Optional[str] = None
    discount_usd: Optional[float] = None

    items: List["OrderItem"] = Relationship(back_populates="order")

class OrderItem(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    order_id: Optional[int] = Field(default=None, foreign_key="order.id")
    product_id: Optional[str] = Field(
        default=None,
        sa_column=Column(String, ForeignKey("product.id", ondelete="SET NULL"), nullable=True)
    )
    product_name: str = Field(default="Unknown Product")
    product_image: Optional[str] = None
    product_detail_number: Optional[str] = None
    quantity: int
    price_at_purchase: float
    
    order: Optional[Order] = Relationship(back_populates="items")
    product: Optional["Product"] = Relationship()

class Settings(SQLModel, table=True):
    key: str = Field(primary_key=True)
    value: str

class Page(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    slug: str = Field(unique=True, index=True)
    title: str
    content: str
    is_published: bool = Field(default=True)
    location: str = Field(default="footer") # header, footer, both, none

class User(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    username: str = Field(unique=True, index=True)
    hashed_password: str
    refresh_token: Optional[str] = None # New field for refresh token

class StaticPageSEO(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    slug: str = Field(unique=True, index=True)
    meta_title: Optional[str] = None
    meta_description: Optional[str] = None

class Review(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    image_url: str
    created_at: datetime = naive_created_at()
    sort_order: int = Field(default=0, index=True)


class ProductReview(SQLModel, table=True):
    """Відгук на конкретний товар.

    Окремі відгуки на товар не змішуються з галереєю фото-відгуків (Review):
    галерея показує магазин загалом, а тут - оцінка й текст саме про цю
    деталь, які менеджер додає з адмінки.
    """

    id: Optional[int] = Field(default=None, primary_key=True)
    product_id: str = Field(index=True)
    author: str
    rating: int = Field(default=5)
    text: str
    created_at: datetime = naive_created_at()
    sort_order: int = Field(default=0, index=True)
    # Відгук покупця з сайту приходить прихованим: спершу його бачить адмін
    # і вирішує, публікувати чи ні.
    is_published: bool = Field(default=True, index=True)

class CustomerPromoCodeLink(SQLModel, table=True):
    customer_id: int = Field(foreign_key="customer.id", primary_key=True)
    promocode_id: int = Field(foreign_key="promocode.id", primary_key=True)

class CustomerEmailListLink(SQLModel, table=True):
    customer_id: int = Field(foreign_key="customer.id", primary_key=True)
    email_list_id: int = Field(foreign_key="emaillist.id", primary_key=True)

class EmailList(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    created_at: datetime = naive_created_at()

    customers: List["Customer"] = Relationship(
        back_populates="email_lists", link_model=CustomerEmailListLink
    )

class Customer(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    email_hash: str = Field(unique=True, index=True)
    encrypted_email: str
    encrypted_first_name: Optional[str] = None
    encrypted_last_name: Optional[str] = None
    encrypted_phone: Optional[str] = None
    encrypted_default_address: Optional[str] = None
    hashed_password: Optional[str] = None
    is_verified: bool = Field(default=False)
    verification_token: Optional[str] = None
    token_expires_at: Optional[datetime] = naive_nullable_dt()
    reset_token_hash: Optional[str] = None
    reset_token_expires: Optional[datetime] = naive_nullable_dt()
    discount_type: Optional[str] = None
    discount_value: Optional[float] = None
    cart_data: Optional[str] = None
    created_at: datetime = naive_created_at()

    promocodes: List["PromoCode"] = Relationship(
        back_populates="customers", link_model=CustomerPromoCodeLink
    )
    email_lists: List["EmailList"] = Relationship(
        back_populates="customers", link_model=CustomerEmailListLink
    )

class GarageCar(SQLModel, table=True):
    """Автомобіль у «Моєму Гаражі», прив'язаний до акаунта покупця.

    Раніше гараж жив лише в localStorage браузера, тож авто не переїжджало на
    інший пристрій. Тепер він зберігається на сервері, а localStorage лишається
    як швидкий кеш і як режим для незалогінених.
    """

    id: Optional[int] = Field(default=None, primary_key=True)
    customer_id: int = Field(foreign_key="customer.id", index=True)
    vin: Optional[str] = Field(default=None, index=True)
    plate: Optional[str] = None
    model: str
    generation: Optional[str] = None
    year: Optional[int] = None
    drive: Optional[str] = None
    plant: Optional[str] = None
    body_type: Optional[str] = None
    description: Optional[str] = None
    is_active: bool = Field(default=False)
    created_at: datetime = naive_created_at()


class PromoCode(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    code: str = Field(unique=True, index=True)
    discount_type: str # 'percent', 'usd', 'uah'
    discount_value: float
    scope: str # 'everyone', 'selected'
    is_active: bool = Field(default=True)
    created_at: datetime = naive_created_at()

    customers: List[Customer] = Relationship(
        back_populates="promocodes", link_model=CustomerPromoCodeLink
    )


class SearchQueryLog(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    query: str = Field(index=True)
    results_count: int = Field(default=0, index=True)
    created_at: datetime = naive_created_at(index=True)


class Schematic(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    title: str
    model: str = Field(index=True)
    generation: str = Field(index=True)
    section: str = Field(index=True)
    subsystem: str = Field(index=True)
    image_url: str
    sort_order: int = Field(default=0, index=True)
    # Поворот полотна схеми в градусах: 0/90/180/270 (-90 нормализуется в 270
    # на слое schemas при сохранении). Дефолт 0 - старые строки.
    rotation_deg: int = Field(default=0)
    # Стабільний зв'язок зі вузлом каталогу (розділ/підсистема). Тексти
    # section/subsystem - копія назви на момент створення; після перейменування
    # категорії вони розходяться, і схема «зникає». id переживає перейменування
    # й переміщення. ON DELETE SET NULL: видалення вузла каталогу не видаляє
    # схему - вона лишається в кошику «Без категорії» і її можна прив'язати.
    subcategory_id: Optional[int] = Field(
        default=None, foreign_key="subcategory.id", index=True
    )
    # Вузол дерева схем (id = id підкатегорії каталогу), похідний від
    # catalog_subcategory_id; subcategory_id лишається лише для старих даних.
    schematic_node_id: Optional[int] = Field(
        default=None, foreign_key="schematic_nodes.id", index=True
    )
    # Схема прямо на моделі (= категорії каталогу), без підкатегорії.
    schematic_model_id: Optional[int] = Field(
        default=None, foreign_key="schematic_models.id", index=True
    )
    # Прив'язка до підкатегорії каталогу за id: переноси її не збивають,
    # видалення підкатегорії -> NULL, схема у списку «Без прив'язки».
    catalog_subcategory_id: Optional[int] = Field(
        default=None, foreign_key="subcategory.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = naive_created_at()

    hotspots: List["SchematicHotspot"] = Relationship(back_populates="schematic", sa_relationship_kwargs={"cascade": "all, delete-orphan"})


class SchematicModel(SQLModel, table=True):
    """Модель у дереві схем: відображення категорії каталогу (id той самий)."""

    __tablename__ = "schematic_models"

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str = Field(index=True)
    image: Optional[str] = None
    sort_order: int = Field(default=0)
    show_in_schematics: bool = Field(default=True)
    created_at: datetime = naive_created_at()
    from_catalog: Optional[bool] = None  # рядок створила перебудова з каталогу


class SchematicNode(SQLModel, table=True):
    """Вузол дерева схем: покоління (корінь з роками в code) -> розділ -> підсистема."""

    __tablename__ = "schematic_nodes"

    id: Optional[int] = Field(default=None, primary_key=True)
    model_id: int = Field(foreign_key="schematic_models.id", index=True)
    parent_id: Optional[int] = Field(default=None, foreign_key="schematic_nodes.id", index=True)
    name: str
    code: Optional[str] = None
    image: Optional[str] = None
    # Где рендерить фото узла в дереве: photo/none/left/right/top/bottom.
    # Дефолт left - текущее поведение (фото слева).
    photo_placement: str = Field(default="left")
    sort_order: int = Field(default=0)


class SchematicHotspot(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    schematic_id: int = Field(foreign_key="schematic.id", index=True)
    number: int
    x: float
    y: float
    part_number: Optional[str] = None
    name: str
    product_id: Optional[str] = Field(default=None, foreign_key="product.id")
    variants_json: Optional[str] = None
    sort_order: int = Field(default=0)

    schematic: Optional[Schematic] = Relationship(back_populates="hotspots")
    product: Optional[Product] = Relationship()

