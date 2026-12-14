import io
import json
import re
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File, Form, Query
from sqlmodel import Session, select, func, col, delete
from sqlalchemy import and_, or_, update, text, inspect as sa_inspect
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import selectinload

from database import get_session
from models import Category, Schematic, SchematicHotspot, SchematicModel, SchematicNode, Product, ProductSubcategoryLink, Subcategory
from schemas import (
    SchematicRead,
    SchematicSummary,
    SchematicMatchedPart,
    SchematicCreate,
    SchematicUpdate,
    SchematicHotspotRead,
    HotspotVariant,
    ProductRead
)
from dependencies import get_current_admin
from services.image_uploader import image_uploader
from services.pricing import compute_price_fields, get_exchange_rate

router = APIRouter(prefix="/schematics", tags=["schematics"])

PHOTO_PLACEMENTS = {"photo", "none", "left", "right", "top", "bottom"}


def _normalize_photo_placement(value):
    """Placement фото узла дерева СХЕМ. None/пусто - не передавать (None)."""
    if value is None:
        return None
    clean = str(value).strip().lower()
    if clean == "":
        return None
    if clean not in PHOTO_PLACEMENTS:
        raise HTTPException(
            status_code=422,
            detail="photo_placement must be one of photo, none, left, right, top, bottom",
        )
    return clean

# Той самий rule, що й у магазині (tesla-parts-shop/utils/partType.ts):
# поле part_type → назва товару → опис. Потрібно, щоб «Оригінал/Аналог» на схемі,
# у кошику та на сторінці товару завжди збігались.
_ORIGINAL_RE = re.compile(r"ориг[іи]нал|original", re.IGNORECASE)
_ANALOG_RE = re.compile(r"аналог", re.IGNORECASE)

# --- Пошук деталі за парт-номером --------------------------------------------
# Парт-номер пишуть по-різному: «1499151-00-C», «149915100C», «1499151 00 C».
# Тому додатково порівнюємо «стиснуті» значення — без розділових знаків.
_COMPACT_SQL_RE = r"[^0-9a-zа-яіїєґ]"
_COMPACT_PY_RE = re.compile(_COMPACT_SQL_RE)
# Мінімальна довжина стиснутого запиту, щоб не ловити все підряд на «1» чи «a».
_COMPACT_MIN_LEN = 3

# Покоління, які в каталозі звуться інакше, ніж у базі схем.
# «Classic» (2017-2023) у БД має generation='Стандартна', тому прямий
# LIKE '%classic%' давав порожній список схем для цього покоління.
CLASSIC_GENERATION_NAMES = {
    "classic",
    "стандартна",
    "стандартне",
    "standard",
    "base",
    "default",
}
def _generation_filter_condition(generation: str):
    """SQL-умова відбору схем за поколінням.

    Базове покоління (Classic) - це білий список назв, а не «все, крім
    відомих». Раніше тут були зашиті highland/juniper/palladium тощо, тому
    будь-яке НОВЕ покоління (Future, Refresh, будь-що) автоматично попадало
    в Classic. Тепер нове покоління ніколи не змішується з базовим.
    """
    gen = (generation or "").strip().lower()
    column = func.lower(func.trim(Schematic.generation))
    if not gen or gen in CLASSIC_GENERATION_NAMES:
        return or_(
            Schematic.generation.is_(None),
            column == "",
            column.in_(sorted(CLASSIC_GENERATION_NAMES)),
        )
    return column.like(f"%{gen}%")


# Базові покоління: у БД це «Стандартна», у каталозі - Classic. Рядки такого
# покоління - фундамент, до якого домішуються власні рядки нового покоління.
BASE_GENERATION_NAMES = {
    "СТАНДАРТНА",
    "СТАНДАРТНЕ",
    "STANDARD",
    "CLASSIC",
    "BASE",
    "БАЗОВА",
    "DEFAULT",
}


def _norm_key(value: Optional[str]) -> str:
    """Назва для порівняння: без регістру та зайвих пробілів."""
    return re.sub(r"\s+", " ", (value or "").strip()).upper()


def _is_base_generation(generation: Optional[str]) -> bool:
    return _norm_key(generation) in BASE_GENERATION_NAMES


def _epc_generation_nodes(session: Session, model) -> List[SchematicNode]:
    """Усі вузли-покоління моделі З ДЕРЕВА СХЕМ, від найстарішого до найновішого.

    Покоління - корінь дерева схем із роками на початку code. Сортування за
    роком з code, потім за sort_order.
    """
    if isinstance(model, SchematicModel):
        epc_model = model
    elif isinstance(model, int):
        epc_model = session.get(SchematicModel, model)
    else:
        epc_model = _epc_model_by_name(session, model)
    if epc_model is None:
        return []
    roots = session.exec(
        select(SchematicNode).where(
            SchematicNode.model_id == epc_model.id,
            SchematicNode.parent_id.is_(None),
        )
    ).all()
    nodes = [node for node in roots if _is_generation_subcategory(node)]

    def order(node: SchematicNode):
        year_start, year_end = _generation_year_range(node.code)
        return (
            year_start is None,
            year_start if year_start is not None else 9999,
            year_end if year_end is not None else 9999,
            -(node.sort_order or 0),
            node.id or 0,
        )

    return sorted(nodes, key=order)


def _catalog_generation_nodes(session: Session, model: str) -> List[SchematicNode]:
    # Ім'я лишено для наявних викликів; джерело тепер - дерево схем, не каталог.
    return _epc_generation_nodes(session, model)


def _base_generation_name(session: Session, model: str) -> str:
    """Назва базового покоління моделі - найстаріший вузол каталогу."""
    nodes = _catalog_generation_nodes(session, model)
    if nodes:
        return nodes[0].name
    return DEFAULT_GENERATION


def _generation_key(value: Optional[str]) -> str:
    key = _norm_key(value)
    return "classic" if key in BASE_GENERATION_NAMES else key


# Единое правило поколения (2026-12-12, EPC open-range): код поколения -
# год 19xx/20xx, за которым следует дефис или многоточие. Открытый конец
# допустим: "2024-", "2025 -", "2025 - ...", "2025...", "2025-...".
# Многоточие может быть записано с пробелами между точками ("2025-. ..",
# "2025. ..") - это тот же знак. Одиночный год без дефиса и без многоточия
# ("2025", "1111", "39") поколением НЕ считается - действующая семантика
# сохранена сознательно: одиночный год не образует периода.
_ELLIPSIS_RE_SRC = r"(?:\.\s*\.\s*\.+)"
_YEAR_SRC = r"(?:19|20)\d{2}"
_GENERATION_RANGE_SRC = (
    rf"({_YEAR_SRC})\s*(?:-|{_ELLIPSIS_RE_SRC})\s*({_YEAR_SRC})?"
    rf"\s*(?:{_ELLIPSIS_RE_SRC})?"
)
_GENERATION_PREFIX_RE = re.compile(rf"^\s*{_GENERATION_RANGE_SRC}")
_YEAR_SUFFIX_RE = re.compile(rf"\s*\(?\s*{_GENERATION_RANGE_SRC}\s*\)?\s*$")
_YEAR_RANGE_RE = re.compile(_GENERATION_RANGE_SRC)
OPEN_RANGE_END_YEAR = 9999


def _generation_year_range(code: Optional[str]):
    """(год начала, год конца) периода из code поколения.

    Поколение: после года 19xx/20xx обязательно идет дефис или
    многоточие. Открытый конец ("2024-", "2025 -", "2025 - ...",
    "2025...") трактуется как далекое будущее - 9999, чтобы
    сортировки и проверки диапазонов не падали на отсутствии конца.
    Одиночный год без дефиса и многоточия - не поколение: (None, None).
    """
    match = _GENERATION_PREFIX_RE.match(code or "")
    if not match:
        return (None, None)
    start = int(match.group(1))
    end = int(match.group(2)) if match.group(2) else OPEN_RANGE_END_YEAR
    return (start, end)


def _year_range_end(code: Optional[str]) -> Optional[int]:
    """Год конца периода; открытый конец - 9999, не поколение - None."""
    return _generation_year_range(code)[1]


def _generation_canonical(value: Optional[str], code: Optional[str] = None) -> str:
    """Канонічна ідентичність покоління без років періоду.

    «Classic», «Classic 2017-2023» та «Classic (2017-2023)» - одне покоління:
    роки живуть у code вузла періоду, а не в назві. Порожнє покоління
    (плоскі схеми рівня моделі) лишається порожнім і не зливається з Classic.
    """
    raw = (value or "").strip()
    stripped = _YEAR_SUFFIX_RE.sub("", raw).strip().strip("()").strip()
    if not stripped:
        return _generation_key(raw)
    return _generation_key(stripped)


def _generation_code_from_name(value: Optional[str]) -> Optional[str]:
    match = _YEAR_RANGE_RE.search(value or "")
    return re.sub(r"\s+", "", match.group(0)) if match else None


def _effective_model_name(schematic, by_id: dict, models_by_id: dict) -> str:
    """Модель схеми за її місцем у дереві схем; текст - лише запасний варіант."""
    node = by_id.get(schematic.schematic_node_id) if schematic.schematic_node_id else None
    if node is not None:
        model_obj = models_by_id.get(node.model_id)
        if model_obj is not None:
            return (model_obj.name or "").strip()
    if schematic.schematic_model_id:
        model_obj = models_by_id.get(schematic.schematic_model_id)
        if model_obj is not None:
            return (model_obj.name or "").strip()
    return (schematic.model or "").strip()


def _orphan_reason(schematic, by_id: dict, models_by_id: dict) -> Optional[str]:
    """Причина, чому схема вважається відірваною від дерева схем.

    None - прив'язка жива. Інакше: немає прив'язки, вузол/модель відсутні
    в дереві або ланцюжок батьків обірваний (губиться шлях категорії).
    """
    if schematic.schematic_node_id is not None:
        node = by_id.get(schematic.schematic_node_id)
        if node is None:
            return "dangling_node"
        if node.model_id not in models_by_id:
            return "dangling_model"
        seen: set = set()
        current = node
        while current is not None:
            if current.id in seen:
                return "broken_path"
            seen.add(current.id)
            if current.parent_id is None:
                return None
            current = by_id.get(current.parent_id)
            if current is None:
                return "broken_path"
        return None
    if schematic.schematic_model_id is not None:
        return None if schematic.schematic_model_id in models_by_id else "dangling_model"
    return "unassigned"


FLAT_GENERATION_SENTINEL = "__flat__"


def _is_flat_generation_request(generation: Optional[str]) -> bool:
    """Запрос «без поколения»: плоские разделы корня модели.

    Плоские узлы (БЕЗПЕКА, КОЛЕСА, КОМПОНЕНТИ ЗАКРИТТЯ у Model X/S) лежат
    РЯДОМ с поколениями в дереве каталога, а не внутри Classic/Palladium.
    В схемах они - отдельный набор без поколения, а не часть Classic.
    """
    if generation is None:
        return False
    raw = (generation or "").strip().lower()
    if raw in {
        "",
        FLAT_GENERATION_SENTINEL,
        "flat",
        "без покоління",
        "без поколения",
        "no generation",
    }:
        return True
    # _norm_key upper-case-ит и сохраняет '_' ('__flat__' -> '__FLAT__').
    return _norm_key(generation) in {
        "",
        "__FLAT__",
        "FLAT",
        "БЕЗ ПОКОЛІННЯ",
        "БЕЗ ПОКОЛЕНИЯ",
        "NO GENERATION",
    }


def _epc_models(session: Session) -> List[SchematicModel]:
    return session.exec(
        select(SchematicModel).order_by(SchematicModel.sort_order.desc(), SchematicModel.id)
    ).all()


def _epc_all_nodes(session: Session) -> List[SchematicNode]:
    return session.exec(
        select(SchematicNode).order_by(SchematicNode.sort_order.desc(), SchematicNode.id)
    ).all()


def _epc_model_by_name(session: Session, name: Optional[str]) -> Optional[SchematicModel]:
    if not name or not str(name).strip():
        return None
    models = _epc_models(session)
    key = _norm_key(name)
    for m in models:
        if _norm_key(m.name) == key:
            return m
    names = [m.name for m in models if m.name]
    base = _base_category_name(str(name).strip(), names)
    if base:
        for m in models:
            if _norm_key(m.name) == _norm_key(base):
                return m
    return None


def _epc_children_map(nodes: List[SchematicNode]) -> dict:
    children: dict = {}
    for item in nodes:
        children.setdefault(item.parent_id, []).append(item)
    return children


def _epc_node_chain(node: SchematicNode, by_id: dict) -> List[SchematicNode]:
    chain: List[SchematicNode] = []
    current: Optional[SchematicNode] = node
    guard = 0
    while current is not None and guard < 12:
        chain.append(current)
        guard += 1
        current = by_id.get(current.parent_id) if current.parent_id else None
    return chain


def _epc_subtree_ids(node_id: int, children: dict) -> List[int]:
    result: List[int] = []
    stack = [node_id]
    seen = set()
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        result.append(current)
        stack.extend(child.id for child in children.get(current, []) if child.id is not None)
    return result


def _epc_node_by_text_path(schematic, models: List[SchematicModel], children: dict) -> Optional[SchematicNode]:
    """Вузол дерева схем за текстовим шляхом схеми (fallback без явної прив'язки)."""
    model_key = _norm_key(schematic.model)
    model = next((m for m in models if _norm_key(m.name) == model_key), None)
    if model is None:
        names = [m.name for m in models if m.name]
        base = _base_category_name((schematic.model or "").strip(), names)
        if base:
            model = next((m for m in models if _norm_key(m.name) == _norm_key(base)), None)
    if model is None:
        return None
    roots = [n for n in children.get(None, []) if n.model_id == model.id]
    generation_key = _generation_key(schematic.generation)
    gen_node = None
    if generation_key and not _is_flat_generation_request(schematic.generation):
        gens = [n for n in roots if _is_generation_subcategory(n)]
        gen_node = next(
            (
                n for n in gens
                if _generation_key(n.name) == generation_key
                or _norm_key(n.name) == generation_key
                or _norm_key(_generation_label(n)) == generation_key
            ),
            None,
        )
        if gen_node is None and _is_base_generation(schematic.generation) and gens:
            gen_node = sorted(gens, key=lambda n: (_year_range_start(n.code) or 0, n.id or 0))[0]
    section_name = (schematic.section or "").strip()
    if not section_name:
        return gen_node
    parent_id = gen_node.id if gen_node else None
    section = next(
        (n for n in children.get(parent_id, []) if _norm_key(n.name) == _norm_key(section_name)),
        None,
    )
    if section is None and gen_node is not None:
        section = next(
            (n for n in roots if not _is_generation_subcategory(n) and _norm_key(n.name) == _norm_key(section_name)),
            None,
        )
    if section is None:
        return None
    subsystem_name = (schematic.subsystem or "").strip()
    if subsystem_name:
        sub = next(
            (n for n in children.get(section.id, []) if _norm_key(n.name) == _norm_key(subsystem_name)),
            None,
        )
        if sub is not None:
            return sub
    return section


def _epc_effective_node_ids(session: Session, schematics=None) -> dict:
    """schematic_id -> id вузла дерева схем: явна прив'язка, далі шлях текстом."""
    models = _epc_models(session)
    nodes = _epc_all_nodes(session)
    by_id = {n.id: n for n in nodes}
    children = _epc_children_map(nodes)
    if schematics is None:
        schematics = session.exec(select(Schematic)).all()
    result: dict = {}
    for schematic in schematics:
        if schematic.id is None:
            continue
        if schematic.schematic_node_id and schematic.schematic_node_id in by_id:
            result[schematic.id] = schematic.schematic_node_id
            continue
        node = _epc_node_by_text_path(schematic, models, children)
        if node is not None and node.id is not None:
            result[schematic.id] = node.id
    return result


def _epc_resolve_placement(session, node, by_id, models_by_id) -> Optional[dict]:
    """Модель / покоління / розділ / підсистема за вузлом дерева схем."""
    if node is None:
        return None
    chain = _epc_node_chain(node, by_id)
    model_obj = models_by_id.get(node.model_id)
    model = (model_obj.name if model_obj else "").strip()
    gen_node = next((n for n in chain if n.parent_id is None and _is_generation_subcategory(n)), None)
    if gen_node is not None:
        generation = (gen_node.name or "").strip()
    elif model_obj is not None and _epc_generation_nodes(session, model_obj):
        generation = ""
    else:
        generation = _normalize_generation_name(_base_generation_name(session, model)) if model else ""
    filtered = [n for n in chain if not _is_generation_subcategory(n)]
    if len(filtered) >= 2:
        section, subsystem = filtered[1].name, filtered[0].name
    elif filtered:
        section, subsystem = filtered[0].name, ""
    else:
        section, subsystem = "", ""
    return {
        "model": model,
        "generation": _normalize_generation_name(generation),
        "section": section,
        "subsystem": subsystem,
    }


def _strict_generation_schematic_ids(session: Session, model, generation):
    """Id схем строго у цьому поколінні дерева схем (плоскі - окремо).

    Джерело місця схеми - вузол дерева схем (schematic_node_id), далі
    текстовий шлях усередині того самого дерева. Каталог магазину не читається.
    """
    model_key = _norm_key(model)
    epc_model = _epc_model_by_name(session, model)
    gen_nodes = _epc_generation_nodes(session, epc_model) if epc_model else []
    flat_request = _is_flat_generation_request(generation)
    requested = "" if flat_request else _generation_canonical(generation)

    nodes = _epc_all_nodes(session)
    by_id = {n.id: n for n in nodes}
    all_schematics = session.exec(select(Schematic)).all()
    eff_ids = _epc_effective_node_ids(session, all_schematics)

    def effective_node(schematic):
        node_id = eff_ids.get(schematic.id)
        return by_id.get(node_id) if node_id else None

    def model_matches(schematic) -> bool:
        # Місце в дереві схем - джерело правди про модель: збережений текст
        # моделі не тягне схему в чужу модель, якщо вузол уже в іншій моделі.
        node = effective_node(schematic)
        if node is not None:
            return epc_model is not None and node.model_id == epc_model.id
        if schematic.schematic_model_id is not None:
            return schematic.schematic_model_id == (epc_model.id if epc_model else None)
        return _norm_key(schematic.model) == model_key

    def placement_key(schematic) -> str:
        node = effective_node(schematic)
        if node is None:
            return ""
        chain = _epc_node_chain(node, by_id)
        gen_node = next(
            (n for n in chain if n.parent_id is None and _is_generation_subcategory(n)),
            None,
        )
        if gen_node is not None:
            return _generation_canonical(gen_node.name, gen_node.code)
        # Дубль покоління без code (назва з роками): корінь ланцюжка з роками
        # в назві канонічно належить тому самому поколінню.
        root = chain[-1] if chain else None
        if root is not None and _generation_code_from_name(root.name):
            return _generation_canonical(root.name)
        return ""

    def matches(schematic) -> bool:
        key = placement_key(schematic)
        if flat_request:
            return key == ""
        if key and key == requested:
            return True
        # Легасі: у моделі немає вузлів поколінь у дереві схем, а вітрина просить
        # єдине «покоління» за замовчуванням - це ті самі плоскі схеми.
        return not gen_nodes and key == ""

    return [
        schematic.id
        for schematic in all_schematics
        if schematic.id is not None and model_matches(schematic) and matches(schematic)
    ]


def _merged_generation_schematic_ids(session: Session, model, generation):
    """Id злитого набору: базове покоління + власні схеми цього покоління.

    Вітрина історично показувала на Highland усі базові схеми Model 3 плюс
    власні рядки (власний заміщає базовий з тим самим розділом/підсистемою).
    Це типова поведінка GET /schematics і /schematics/sections; адмінка
    просить own_only=true і отримує лише власні схеми.
    """
    own_ids = _strict_generation_schematic_ids(session, model, generation)
    if _is_flat_generation_request(generation):
        return own_ids
    base_name = _base_generation_name(session, model)
    if _norm_key(generation) == _norm_key(base_name):
        return own_ids
    base_ids = _strict_generation_schematic_ids(session, model, base_name)
    if not base_ids:
        return own_ids
    rows = {item.id: item for item in session.exec(select(Schematic)).all()}
    merged: dict = {}
    # Порядок бази зберігається; власний рядок заміщає базовий у своїй позиції.
    for sid in list(base_ids) + list(own_ids):
        row = rows.get(sid)
        if row is None:
            continue
        merged[(_norm_key(row.section), _norm_key(row.subsystem))] = sid
    return list(merged.values())


def _display_generation_name(schematic, by_id: dict, has_generations: bool):
    """Покоління для вітрини - з місця вузла в дереві схем, не зі stored-тексту.

    Плоскі схеми (старі записи з generation='Classic') віддаємо без
    покоління, щоб вітрина не показувала їх під Classic.
    """
    if not schematic.schematic_node_id:
        return schematic.generation
    sub = by_id.get(schematic.schematic_node_id)
    if sub is None:
        return schematic.generation
    chain = _epc_node_chain(sub, by_id)
    gen_node = next(
        (n for n in chain if n.parent_id is None and _is_generation_subcategory(n)),
        None,
    )
    if gen_node is not None:
        return _generation_label(gen_node)
    return "" if has_generations else schematic.generation


def _merged_generation_schematics(
    session: Session, model: str, generation: Optional[str]
) -> List[Schematic]:
    """Схеми покоління = базовий набір + власні рядки цього покоління.

    Власний рядок заміщає базовий з тим самим (розділ, підсистема): у Highland
    так замінені 3 пари і додана власна СТЕЛЯ. Для базового покоління
    повертається чистий базовий набір БЕЗ дедуплікації - інакше Classic
    втратить свій дубль «ЗАХИСТИ ЗАДНІ».
    """
    model_name = (model or "").strip()
    if not model_name:
        return []
    model_condition = func.lower(Schematic.model) == model_name.lower()

    # Гілки дерева схем: базова (Classic) і цього покоління.
    base_name = _base_generation_name(session, model_name)
    base_branch = _generation_branch(session, model_name, base_name)
    is_base_request = (
        not (generation or "").strip()
        or _norm_key(generation) == _norm_key(base_name)
        or _is_base_generation(generation)
    )
    own_branch = (
        None
        if is_base_request
        else _generation_branch(session, model_name, generation)
    )

    def subtree_ids(branch) -> set:
        if branch is None:
            return set()
        rows = session.exec(
            select(SchematicNode).where(SchematicNode.model_id == branch.model_id)
        ).all()
        children: dict = {}
        for node in rows:
            if node.parent_id is not None:
                children.setdefault(node.parent_id, []).append(node.id)
        result: set = set()
        stack = [branch.id]
        while stack:
            current = stack.pop()
            if current in result:
                continue
            result.add(current)
            stack.extend(children.get(current, []))
        return result

    base_ids = subtree_ids(base_branch)
    own_ids = subtree_ids(own_branch)

    def branch_condition(ids: set):
        if not ids:
            return None
        return Schematic.schematic_node_id.in_(list(ids))

    base_text = _generation_filter_condition(base_name)
    base_condition = base_text
    if branch_condition(base_ids) is not None:
        base_condition = or_(base_text, branch_condition(base_ids))
    base_rows = session.exec(
        select(Schematic).where(model_condition, base_condition).order_by(
            Schematic.sort_order, Schematic.id
        )
    ).all()

    own_rows: List[Schematic] = []
    if not is_base_request and own_branch is not None:
        own_text = _generation_filter_condition(generation or "")
        own_condition = own_text
        if branch_condition(own_ids) is not None:
            own_condition = or_(own_text, branch_condition(own_ids))
        own_rows = session.exec(
            select(Schematic).where(model_condition, own_condition).order_by(
                Schematic.sort_order, Schematic.id
            )
        ).all()

    merged: dict = {}
    for row in list(base_rows) + list(own_rows):
        merged[(_norm_key(row.section), _norm_key(row.subsystem))] = row
    return list(merged.values())


def _generation_branch(session, model: str, generation: Optional[str]):
    """Вузол-покоління в дереві схем: Model 3 → Highland / Classic."""
    epc_model = _epc_model_by_name(session, model)
    if epc_model is None:
        return None
    gens = _epc_generation_nodes(session, epc_model)
    if not gens:
        return None
    gen_clean = _norm_key(generation)
    if not gen_clean or _is_base_generation(generation):
        return gens[0]
    for node in gens:
        if (
            _norm_key(node.name) == gen_clean
            or _norm_key(_generation_label(node)) == gen_clean
            or _generation_key(node.name) == _generation_key(generation)
            or _generation_canonical(node.name, node.code) == _generation_canonical(generation)
        ):
            return node
    # Fallback: єдиний корінь покоління серед прив'язаних схем цієї моделі.
    by_id = {n.id: n for n in _epc_all_nodes(session)}
    roots_by_id = {n.id: n for n in gens}
    found: set = set()
    for sch in session.exec(
        select(Schematic).where(
            Schematic.schematic_node_id.is_not(None),
            func.lower(Schematic.model) == (epc_model.name or "").lower(),
        )
    ).all():
        node = by_id.get(sch.schematic_node_id)
        guard = 0
        while node is not None and node.parent_id is not None and guard < 10:
            node = by_id.get(node.parent_id)
            guard += 1
        if node is not None and node.id in roots_by_id:
            found.add(node.id)
    if len(found) == 1:
        return roots_by_id[found.pop()]
    return None


def _normalize_generation_name(generation: Optional[str]) -> str:
    """«Classic» - це людська назва базового покоління; у БД воно «Стандартна»."""
    gen = (generation or "").strip()
    if gen.lower() in CLASSIC_GENERATION_NAMES:
        return DEFAULT_GENERATION
    return gen


def _year_range_start(code: Optional[str]) -> Optional[int]:
    """Рік початку покоління з code каталогу.

    Відкритий діапазон теж рахується: «2024-» і «2025 -» - це покоління.
    Раніше regex вимагав ДВА роки, тому Highland («2024-») не вважався
    вузлом покоління: магазин не показував вибір покоління для Model 3.
    """
    return _generation_year_range(code)[0]


def _is_generation_code(code: Optional[str]) -> bool:
    """Код покоління: 19xx/20xx з діапазоном або відкритим діапазоном.

    «2015 - 2021», «2025 -», «2025 - ...», «2027...» - покоління.
    «1111», «39», одиночний рік без дефіса і многоточчя - ні (семантика
    збережена). Єдине правило - _generation_year_range.
    """
    return _generation_year_range(code)[0] is not None


def _is_generation_subcategory(node) -> bool:
    """Вузол покоління: корінь дерева з роками-діапазоном в code."""
    if node.parent_id is not None:
        return False
    return _is_generation_code(node.code)


def _generation_label(node: Subcategory) -> str:
    name = (node.name or "").strip()
    code = (node.code or "").strip()
    if not code:
        return name
    if _norm_key(name).endswith(_norm_key(code)):
        return name
    return f"{name} {code}".strip()



def _compact_part(value: Optional[str]) -> str:
    """«1499151-00-C» → «149915100c» (для порівняння номерів без розділювачів)."""
    return _COMPACT_PY_RE.sub("", (value or "").lower())


def _sql_compact(column):
    """Те саме стиснення, але на боці Postgres (для WHERE)."""
    return func.regexp_replace(
        func.lower(func.coalesce(column, "")), _COMPACT_SQL_RE, "", "g"
    )


def _variant_parts(variants_json: Optional[str]) -> List[dict]:
    """Варіанти деталі зі схеми: [{name, product_id, ...}, ...]."""
    if not variants_json:
        return []
    try:
        parsed = json.loads(variants_json)
    except (ValueError, TypeError):
        return []
    return [item for item in parsed if isinstance(item, dict)]


def _variant_code(name: str) -> str:
    """«110681800A - Датчик температури…» → «110681800A»."""
    head = (name or "").split(" - ")[0].strip()
    return head if head and head.upper() == head else ""


def _search_term_matches(term: str, compact: str, *values: Optional[str]) -> bool:
    """Чи збігається запит хоч з одним значенням (звичайно або без розділювачів)."""
    low = term.lower()
    for value in values:
        if not value:
            continue
        text = value.lower()
        if low in text:
            return True
        if len(compact) >= _COMPACT_MIN_LEN and compact in _compact_part(value):
            return True
    return False


def _resolve_part_type(product) -> Optional[str]:
    if product is None:
        return None
    if product.part_type in ("original", "analog"):
        return product.part_type
    name = product.name or ""
    if _ANALOG_RE.search(name):
        return "analog"
    if _ORIGINAL_RE.search(name):
        return "original"
    description = product.description or ""
    if _ANALOG_RE.search(description):
        return "analog"
    if _ORIGINAL_RE.search(description):
        return "original"
    return None

def _format_hotspot(
    hotspot: SchematicHotspot,
    products_by_id: Optional[dict] = None,
    exchange_rate: Optional[float] = None
) -> SchematicHotspotRead:
    variants = []
    raw_variants = []
    if hotspot.variants_json:
        try:
            parsed = json.loads(hotspot.variants_json)
            if isinstance(parsed, list):
                raw_variants = [v for v in parsed if isinstance(v, dict)]
                variants = [HotspotVariant(**v) for v in raw_variants]
        except Exception:
            variants = []
            raw_variants = []

    # Варіант, привʼязаний до товару каталогу, показує АКТУАЛЬНІ ціну,
    # наявність і НАЗВУ з каталогу, а не знімок на момент привʼязки. Саме тому
    # зміна ціни чи перейменування в каталозі одразу видно на схемах.
    # (Раніше назва лишалась знімком — після перейменування товару схеми
    # показували стару назву.)
    if products_by_id:
        for variant in variants:
            product = products_by_id.get(variant.product_id) if variant.product_id else None
            if not product:
                continue
            # Ціна - як у каталозі API: priceUAH рахується з priceUSD за
            # курсом магазину (services.pricing.compute_price_fields).
            # Сирий product.priceUAH у БД може відставати після зміни курсу,
            # тому схема розходилася з каталогом саме по гривні.
            if exchange_rate:
                live_usd, live_uah = compute_price_fields(product, exchange_rate)
                variant.priceUAH = live_uah
                variant.priceUSD = live_usd
            else:
                variant.priceUAH = product.priceUAH or 0.0
                if product.priceUSD:
                    variant.priceUSD = product.priceUSD
            variant.inStock = product.inStock
            # Картинка товару: у кошику показуємо фото деталі, а не схему вузла
            if product.image:
                variant.image = product.image
            # Тип («Оригінал»/«Аналог») теж беремо з товару каталогу — саме він
            # показується на сторінці товару, тож на схемі й у кошику має бути той самий
            resolved_type = _resolve_part_type(product)
            if resolved_type:
                variant.type = resolved_type
            # Назва — з товару. Артикул не дублюємо: назва товару в каталозі
            # його вже містить («189618900A - Комплект ...») — перевіряємо префікс.
            live_name = (product.name or "").strip()
            detail_no = (product.detail_number or "").strip()
            if detail_no and live_name and not live_name.lower().startswith(detail_no.lower()):
                live_name = f"{detail_no} - {live_name}"
            elif not live_name:
                live_name = detail_no
            if live_name:
                variant.name = live_name

    # Read-time refresh знімка: variants_json у відповіді має нести ті самі
    # актуальні ціни, що й variants вище. Знімок у БД не правимо - лише
    # перезбираємо рядок на віддачі: для варіантів із знайденим товаром
    # накладаємо оновлені поля на вихідний словник (невідомі ключі та
    # порядок зберігаємо), для варіантів без товару лишаємо словник як є. Якщо жодного
    # товару не знайдено - віддаємо вихідний рядок без змін.
    variants_json_out = hotspot.variants_json
    if products_by_id and raw_variants and variants:
        refreshed_raw = []
        changed = False
        for raw_variant, variant in zip(raw_variants, variants):
            product = products_by_id.get(variant.product_id) if variant.product_id else None
            if not product:
                refreshed_raw.append(raw_variant)
                continue
            merged_variant = dict(raw_variant)
            merged_variant.update(variant.model_dump())
            refreshed_raw.append(merged_variant)
            changed = True
        if changed:
            variants_json_out = json.dumps(refreshed_raw, ensure_ascii=False)

    product_read = None
    if hotspot.product:
        single_price_usd = hotspot.product.priceUSD
        single_price_uah = hotspot.product.priceUAH
        if exchange_rate:
            single_price_usd, single_price_uah = compute_price_fields(hotspot.product, exchange_rate)
        product_read = ProductRead(
            id=hotspot.product.id,
            name=hotspot.product.name,
            category=hotspot.product.category,
            priceUSD=single_price_usd,
            priceUAH=single_price_uah,
            image=hotspot.product.image,
            description=hotspot.product.description,
            inStock=hotspot.product.inStock,
            detail_number=hotspot.product.detail_number,
            cross_number=hotspot.product.cross_number,
            part_type=_resolve_part_type(hotspot.product),
            created_at=hotspot.product.created_at,
            images=[img.url for img in hotspot.product.images] if hotspot.product.images else []
        )

    return SchematicHotspotRead(
        id=hotspot.id,
        schematic_id=hotspot.schematic_id,
        number=hotspot.number,
        x=hotspot.x,
        y=hotspot.y,
        part_number=hotspot.part_number,
        name=hotspot.name,
        product_id=hotspot.product_id,
        variants_json=variants_json_out,
        sort_order=hotspot.sort_order,
        product=product_read,
        variants=variants
    )

@router.get("", response_model=List[SchematicSummary])
def list_schematics(
    model: Optional[str] = None,
    generation: Optional[str] = None,
    section: Optional[str] = None,
    subsystem: Optional[str] = None,
    q: Optional[str] = None,
    unassigned: bool = False,
    include_all: bool = False,
    own_only: bool = False,
    session: Session = Depends(get_session)
):
    target_model: Optional[str] = None
    if include_all:
        model = None
        generation = None
    query = select(Schematic)
    if model and model != "all" and model != "Всі моделі":
        clean_model = model.strip()
        category_names = [
            m.name for m in _epc_models(session) if m.name
        ]
        base_category = _base_category_name(clean_model, category_names)
        target_model = base_category or clean_model
        if base_category and (not generation or generation == "Всі покоління"):
            generation = clean_model[len(base_category):].strip()
        if generation and generation not in ("Всі покоління", "all", "Усі покоління"):
            # Без текстового SQL-фільтра за моделлю: нижче strict_ids
            # відбирає лише схеми місця цієї моделі/покоління в дереві схем,
            # а текст моделі у старих записах може розходитися з вузлом.
            pass
        else:
            for condition in _owns_name_conditions(
                target_model, None, category_names, session
            ):
                query = query.where(condition)

    # unassigned фільтрується після вибірки через _orphan_reason: окрім
    # схем без прив'язки сюди потрапляють висячі вузли/моделі та обірвані
    # ланцюжки батьків (втрачений шлях категорії/підкатегорії).

    if target_model and generation is not None and generation not in ("Всі покоління", "all", "Усі покоління"):
        # own_only=true (адмінка) - лише ВЛАСНІ схеми покоління, строго по
        # місцю в дереві схем. Типово (вітрина) - злитий набір: базове
        # покоління + власні схеми, як було історично.
        if own_only:
            strict_ids = _strict_generation_schematic_ids(session, target_model, generation)
        else:
            strict_ids = _merged_generation_schematic_ids(session, target_model, generation)
        query = query.where(Schematic.id.in_(strict_ids or [-1]))
    elif generation and generation not in ("Всі покоління", "all", "Усі покоління"):
        query = query.where(_generation_filter_condition(generation))
    # Порівняння через TRIM з обох боків: у БД трапляються записи із зайвими
    # пробілами (напр. subsystem '...ОХОЛОДЖЕННЯ ' у схеми 96), а сайт шле чисте
    # значення зі списку каталогу — exact-match давав (0) «Схем не знайдено».
    if section:
        section_value = section.strip()
        section_condition = func.trim(Schematic.section) == section_value
        # Зв'язок за id переживає перейменування розділу в каталозі
        target_epc_model = _epc_model_by_name(session, target_model) if target_model else None
        linked_sections = [
            node.id
            for node in session.exec(
                select(SchematicNode).where(
                    func.lower(func.trim(SchematicNode.name))
                    == section_value.lower()
                )
            ).all()
            if target_epc_model is None or node.model_id == target_epc_model.id
        ]
        if linked_sections:
            section_condition = or_(
                section_condition, Schematic.schematic_node_id.in_(linked_sections)
            )
        query = query.where(section_condition)
    if subsystem:
        subsystem_value = subsystem.strip()
        subsystem_condition = func.trim(Schematic.subsystem) == subsystem_value
        target_epc_model = _epc_model_by_name(session, target_model) if target_model else None
        linked_subsystems = [
            node.id
            for node in session.exec(
                select(SchematicNode).where(
                    func.lower(func.trim(SchematicNode.name))
                    == subsystem_value.lower()
                )
            ).all()
            if target_epc_model is None or node.model_id == target_epc_model.id
        ]
        if linked_subsystems:
            subsystem_condition = or_(
                subsystem_condition, Schematic.schematic_node_id.in_(linked_subsystems)
            )
        query = query.where(subsystem_condition)
    if q:
        query = query.where(_search_condition(q.strip()))

    query = query.order_by(Schematic.sort_order, Schematic.id)
    schematics = session.exec(query).all()

    matched_by_schematic: dict = {}
    if q:
        matched_by_schematic = _matched_parts_for(
            session, [s.id for s in schematics], q.strip()
        )

    subs_by_id = {item.id: item for item in _epc_all_nodes(session)}
    models_by_id = {item.id: item for item in _epc_models(session)}
    orphan_reasons: dict = {}
    if unassigned:
        kept = []
        for s in schematics:
            reason = _orphan_reason(s, subs_by_id, models_by_id)
            if reason is not None:
                orphan_reasons[s.id] = reason
                kept.append(s)
        schematics = kept
    target_has_generations = bool(
        target_model and _catalog_generation_nodes(session, target_model)
    )
    results = []
    for s in schematics:
        count = session.exec(
            select(func.count(SchematicHotspot.id)).where(SchematicHotspot.schematic_id == s.id)
        ).first() or 0
        results.append(
            SchematicSummary(
                id=s.id,
                title=s.title,
                model=_effective_model_name(s, subs_by_id, models_by_id),
                orphan_reason=orphan_reasons.get(s.id),
                generation=_display_generation_name(
                    s, subs_by_id, target_has_generations
                ),
                section=s.section,
                subsystem=s.subsystem,
                image_url=s.image_url,
                sort_order=s.sort_order,
                rotation_deg=(s.rotation_deg or 0),
                subcategory_id=s.schematic_node_id,
                schematic_node_id=s.schematic_node_id,
                schematic_model_id=s.schematic_model_id,
                created_at=s.created_at,
                hotspots_count=count,
                matched_parts=[
                    SchematicMatchedPart(**item)
                    for item in matched_by_schematic.get(s.id, [])
                ]
            )
        )
    return results


def _search_condition(term: str):
    """Умова пошуку схеми за рядком.

    Шукаємо не лише в назві схеми/підсистеми, а й у ДЕТАЛЯХ на ній: парт-номер,
    назва точки та варіанти (саме так клієнт шукає «де стоїть ця деталь»).
    Без цього пошук за кодом товару не знаходив нічого — скарга клієнта.
    """
    pattern = f"%{term.lower()}%"
    compact = _compact_part(term)

    # Деталі схеми, що збігаються напряму.
    hotspot_ids = select(SchematicHotspot.schematic_id).where(
        func.lower(SchematicHotspot.name).like(pattern)
        | func.lower(func.coalesce(SchematicHotspot.part_number, "")).like(pattern)
        | func.lower(func.coalesce(SchematicHotspot.variants_json, "")).like(pattern)
    )

    conditions = [
        func.lower(Schematic.title).like(pattern),
        func.lower(Schematic.subsystem).like(pattern),
        # Адмінка шукає схеми й за моделлю/розділом: власник часто пам'ятає
        # лише «Model 3» чи «КУЗОВ», а не точну назву схеми.
        func.lower(Schematic.model).like(pattern),
        func.lower(Schematic.section).like(pattern),
        Schematic.id.in_(hotspot_ids),
    ]

    if len(compact) >= _COMPACT_MIN_LEN:
        compact_pattern = f"%{compact}%"
        # Товари каталогу, чий номер/назва збігається.
        product_ids = select(Product.id).where(
            _sql_compact(Product.detail_number).like(compact_pattern)
            | _sql_compact(Product.cross_number).like(compact_pattern)
            | func.lower(Product.name).like(pattern)
            | func.lower(func.coalesce(Product.search_keywords, "")).like(pattern)
        )
        compact_hotspot_ids = select(SchematicHotspot.schematic_id).where(
            _sql_compact(SchematicHotspot.part_number).like(compact_pattern)
            | _sql_compact(SchematicHotspot.variants_json).like(compact_pattern)
            | SchematicHotspot.product_id.in_(product_ids)
        )
        conditions.append(Schematic.id.in_(compact_hotspot_ids))

    return or_(*conditions)


def _matched_parts_for(session: Session, schematic_ids: List[int], term: str) -> dict:
    """Які саме деталі збіглися зі запитом — щоб у магазині показати причину.

    Повертає {schematic_id: [{"number", "part_number", "name", "code"}, ...]}.
    """
    if not schematic_ids:
        return {}
    compact = _compact_part(term)
    hotspots = session.exec(
        select(SchematicHotspot)
        .where(SchematicHotspot.schematic_id.in_(schematic_ids))
        .order_by(SchematicHotspot.schematic_id, SchematicHotspot.number)
    ).all()
    if not hotspots:
        return {}

    product_ids = {h.product_id for h in hotspots if h.product_id}
    products = {}
    if product_ids:
        for product in session.exec(select(Product).where(Product.id.in_(product_ids))).all():
            products[product.id] = product

    matched: dict = {}
    for hotspot in hotspots:
        product = products.get(hotspot.product_id) if hotspot.product_id else None
        hit = _search_term_matches(
            term, compact,
            hotspot.part_number,
            hotspot.name,
            product.detail_number if product else None,
            product.cross_number if product else None,
            product.name if product else None,
            product.search_keywords if product else None,
        )
        code = (hotspot.part_number or "").strip()
        if not hit:
            for variant in _variant_parts(hotspot.variants_json):
                name = variant.get("name") or ""
                if _search_term_matches(term, compact, name):
                    hit = True
                    code = code or _variant_code(name) or name.split(" - ")[0].strip()
                    break
        if not hit:
            continue
        matched.setdefault(hotspot.schematic_id, []).append({
            "number": hotspot.number,
            "part_number": code or None,
            "name": hotspot.name,
            "product_id": hotspot.product_id,
        })
    return matched

@router.get("/sections")
def get_schematic_sections(
    model: Optional[str] = None,
    generation: Optional[str] = None,
    own_only: bool = False,
    session: Session = Depends(get_session)
):
    """Дерево «розділ → підсистеми» для схем обраної моделі.

    Потрібне, щоб у магазині шлях до схеми був як у каталозі:
    авто → розділ (КУЗОВ, НАРУЖНЫЕ КРЕПЛЕНИЯ...) → підсистема → схема.
    """
    category_names_for_order = [
        m.name for m in _epc_models(session) if m.name
    ]

    target_model: Optional[str] = None
    query = select(Schematic)
    if model and model != "all" and model != "Всі моделі":
        clean_model = model.strip()
        base_category = _base_category_name(clean_model, category_names_for_order)
        target_model = base_category or clean_model
        if base_category and (not generation or generation == "Всі покоління"):
            generation = clean_model[len(base_category):].strip()
        # Текстовий фільтр за моделлю додається лише у гілці без strict
        # (нижче): strict-відбір іде за місцем у дереві схем і не повинен
        # відрізатися збереженим текстом моделі старої схеми.

    if target_model and generation is not None and generation not in (
        "Всі покоління",
        "all",
        "Усі покоління",
    ):
        # own_only=true (адмінка) - строго власні схеми покоління;
        # типово (вітрина) - злитий набір з базовим поколінням.
        if own_only:
            strict_ids = _strict_generation_schematic_ids(session, target_model, generation)
        else:
            strict_ids = _merged_generation_schematic_ids(session, target_model, generation)
        schematics = session.exec(
            query.where(Schematic.id.in_(strict_ids or [-1])).order_by(
                Schematic.sort_order, Schematic.id
            )
        ).all()
    else:
        if target_model:
            for condition in _owns_name_conditions(
                target_model, None, category_names_for_order, session
            ):
                query = query.where(condition)
        elif generation and generation != "Всі покоління":
            query = query.where(_generation_filter_condition(generation))
        schematics = session.exec(
            query.order_by(Schematic.sort_order, Schematic.id)
        ).all()

    all_subs = _epc_all_nodes(session)
    subs_by_id = {item.id: item for item in all_subs}
    children_by_parent: dict = {}
    for item in all_subs:
        if item.parent_id is not None:
            children_by_parent.setdefault(item.parent_id, []).append(item)

    def _catalog_position(node: Optional[Subcategory]) -> tuple:
        if node is None:
            return (10 ** 6, 10 ** 6)
        return (-(node.sort_order or 0), node.id or 0)

    # Групуємо за ЯВНОЮ прив'язкою (schematic.subcategory_id), а не за
    # текстами section/subsystem. Через тексти схема після перенесення
    # вузла каталогу лишалась у старому розділі/моделі, а картинки
    # підбирались за однаковими назвами з чужого вузла.
    grouped: dict = {}
    # назва розділу/підсистеми → {покоління: вузол каталогу}. Однакова назва
    # трапляється в Classic і Highland, тому фото не можна брати «перше-ліпше».
    section_meta: dict = {}
    subsystem_meta: dict = {}
    requested_gen = (
        _norm_key(generation)
        if generation and generation not in ("Всі покоління", "all", "Усі покоління")
        else None
    )

    def _meta_add(meta: dict, name: str, gen_key: str, node: Optional[Subcategory]):
        if node is None:
            return
        meta.setdefault(name, {}).setdefault(gen_key, node)

    def _image_for(meta: dict, name: str, fallback: Optional[str]) -> Optional[str]:
        candidates = meta.get(name) or {}
        if requested_gen and requested_gen in candidates:
            node = candidates[requested_gen]
            if node.image:
                return node.image
        for key in ("CLASSIC", "СТАНДАРТНА", "STANDARD", "BASE", ""):
            node = candidates.get(key)
            if node is not None and node.image:
                return node.image
        for node in candidates.values():
            if node.image:
                return node.image
        return fallback

    def _placement_for(meta: dict, name: str) -> str:
        candidates = meta.get(name) or {}
        node = None
        if requested_gen and requested_gen in candidates:
            node = candidates[requested_gen]
        if node is None:
            for key in ("CLASSIC", "СТАНДАРТНА", "STANDARD", "BASE", ""):
                node = candidates.get(key)
                if node is not None:
                    break
        if node is None:
            node = next(iter(candidates.values()), None)
        return (getattr(node, "photo_placement", None) or "left") if node is not None else "left"

    def _order_for(meta: dict, name: str) -> tuple:
        candidates = meta.get(name) or {}
        node = candidates.get(requested_gen) if requested_gen else None
        if node is None:
            node = next(iter(candidates.values()), None)
        return _catalog_position(node)

    _eff_ids = _epc_effective_node_ids(session, schematics)
    _target_epc_model = _epc_model_by_name(session, target_model) if target_model else None
    for item in schematics:
        sub = subs_by_id.get(_eff_ids.get(item.id))
        if _target_epc_model is not None and sub is not None and sub.model_id != _target_epc_model.id:
            # Вузол іншої моделі дерева схем у каталог цієї моделі не тягнемо,
            # навіть якщо збережений текст моделі схеми збігається.
            continue
        if sub is None:
            # Схема без прив'язки не показується в каталозі: адмін має
            # явно вказати, у якому вузлі вона живе.
            continue
        chain = _subcategory_chain(sub, subs_by_id)
        gen_node = next(
            (n for n in chain if n.parent_id is None and _is_generation_subcategory(n)),
            None,
        )
        gen_key = _norm_key(gen_node.name) if gen_node is not None else ""
        filtered = [n for n in chain if not _is_generation_subcategory(n)]
        if len(filtered) >= 2:
            section_node, subsystem_node = filtered[1], filtered[0]
        elif filtered:
            section_node, subsystem_node = filtered[0], None
        else:
            continue
        section_name = (section_node.name or "Інше").strip()
        subsystem_name = (
            (subsystem_node.name or "Інше").strip() if subsystem_node else "Інше"
        )
        bucket = grouped.setdefault(
            section_name,
            {"section": section_name, "count": 0, "subsystems": {}, "image": None},
        )
        bucket["count"] += 1
        _meta_add(section_meta, section_name, gen_key, section_node)
        if not bucket["image"] and item.image_url:
            bucket["image"] = item.image_url
        sub_bucket = bucket["subsystems"].setdefault(
            subsystem_name, {"count": 0, "image": None}
        )
        sub_bucket["count"] += 1
        _meta_add(subsystem_meta, subsystem_name, gen_key, subsystem_node)
        if not sub_bucket["image"] and item.image_url:
            sub_bucket["image"] = item.image_url

    sections = []
    for bucket in grouped.values():
        sections.append({
            "section": bucket["section"],
            "image": _image_for(section_meta, bucket["section"], bucket.get("image")),
            "photo_placement": _placement_for(section_meta, bucket["section"]),
            "count": bucket["count"],
            "subsystems": [
                {
                    "subsystem": name,
                    "count": info["count"],
                    "image": _image_for(subsystem_meta, name, info.get("image")),
                    "photo_placement": _placement_for(subsystem_meta, name),
                }
                for name, info in sorted(bucket["subsystems"].items())
            ],
        })

    for section in sections:
        section["subsystems"].sort(
            key=lambda sub: (
                _order_for(subsystem_meta, sub["subsystem"]),
                sub["subsystem"],
            )
        )
    sections.sort(
        key=lambda item: (
            _order_for(section_meta, item["section"]),
            -item["count"],
            item["section"],
        )
    )
    def _level_items(rows):
        return [
            {
                "id": row.id,
                "title": row.title,
                "image_url": row.image_url,
                "rotation_deg": row.rotation_deg or 0,
                "hotspots_count": len(row.hotspots or []),
            }
            for row in rows
        ]

    model_schematics: list = []
    generation_schematics: list = []
    epc_model = _epc_model_by_name(session, target_model) if target_model else None
    if epc_model is not None:
        model_schematics = _level_items(
            session.exec(
                select(Schematic)
                .where(Schematic.schematic_model_id == epc_model.id)
                .order_by(Schematic.sort_order, Schematic.id)
            ).all()
        )
        if requested_gen:
            gen_node = next(
                (
                    n for n in _epc_generation_nodes(session, epc_model)
                    if _norm_key(n.name) == requested_gen
                    or _generation_key(n.name) == _generation_key(generation or "")
                ),
                None,
            )
            if gen_node is not None:
                generation_schematics = _level_items(
                    session.exec(
                        select(Schematic)
                        .where(Schematic.schematic_node_id == gen_node.id)
                        .order_by(Schematic.sort_order, Schematic.id)
                    ).all()
                )

    return {
        "sections": sections,
        "total": len(schematics),
        "model_schematics": model_schematics,
        "generation_schematics": generation_schematics,
    }


def _subcategory_chain(subcategory: Subcategory, by_id: dict) -> List[Subcategory]:
    """Ланцюг від вузла каталогу вгору до кореня."""
    chain: List[Subcategory] = []
    node: Optional[Subcategory] = subcategory
    guard = 0
    while node is not None and guard < 20:
        chain.append(node)
        node = by_id.get(node.parent_id) if node.parent_id else None
        guard += 1
    return chain


def _is_generation_node(
    node: Subcategory, children: Optional[dict] = None, has_generations: bool = False
) -> bool:
    """Вузол покоління - верхній рівень каталогу з роками в code.

    Головний критерій - роки в code («2017-2023», «2024 - ...»), а не
    наявність дітей. Раніше будь-який каталог із третім рівнем вважався
    таким, що має покоління, і в Model S/X звичайний розділ «ЗОВНІШНЄ
    ОЗДОБЛЕННЯ» помилково відкидався як покоління.
    """
    return _is_generation_subcategory(node)


def _sync_schematic_placements(session, subcategory_ids) -> int:
    # Дерево схем незалежне: синхронізація схем за вузлами каталогу магазину
    # більше не виконується (схеми прив'язані до schematic_nodes).
    return 0


@router.get("/for-subcategory/{subcategory_id}")
def get_schematics_for_subcategory(
    subcategory_id: int,
    session: Session = Depends(get_session)
):
    """Схеми за ТОВАРАМИ магазинної підкатегорії (товарна зв'язка, не деревна).

    Дерева незалежні: магазинний вузол задає лише набір товарів свого
    піддерева. Схеми повертаємо тільки ті, чиї хотспоти посилаються на ці
    товари (product_id або variants). Одноіменні вузли двох дерев одна
    одної не тягнуть.
    """
    subcategory = session.get(Subcategory, subcategory_id)
    if not subcategory:
        return {"schematics": [], "subcategory": None}

    shop_by_id = {item.id: item for item in session.exec(select(Subcategory)).all()}
    shop_children: dict = {}
    for item in shop_by_id.values():
        if item.parent_id is not None:
            shop_children.setdefault(item.parent_id, []).append(item)

    # Мітка розділу/підсистеми для відповіді береться з шляху САМОГО
    # магазинного вузла (опис вузла магазину, не міст між деревами).
    chain = _subcategory_chain(subcategory, shop_by_id)
    filtered = [n for n in chain if not _is_generation_subcategory(n)]
    if len(filtered) >= 2:
        section_label, subsystem_label = filtered[1].name, filtered[0].name
    elif filtered:
        section_label, subsystem_label = filtered[0].name, ""
    else:
        section_label, subsystem_label = "", ""

    # Контекст магазинного вузла (модель + покоління з ланцюжка магазину).
    # Товарна зв'язка без цього контексту притягує в вузол Model 3 схеми
    # Model Y / Model S, чиї точки посилаються на ті самі товари.
    epc_model_names = [m.name for m in _epc_models(session) if m.name]
    shop_model_key: Optional[str] = None
    shop_gen_key: Optional[str] = None
    shop_category = session.get(Category, subcategory.category_id) if subcategory.category_id else None
    if shop_category and (shop_category.name or "").strip():
        cat_name = shop_category.name.strip()
        if _norm_key(cat_name) in {_norm_key(n) for n in epc_model_names}:
            shop_model_key = _norm_key(cat_name)
        else:
            base_cat = _base_category_name(cat_name, epc_model_names)
            if base_cat:
                shop_model_key = _norm_key(base_cat)
                suffix = cat_name[len(base_cat):].strip()
                if suffix:
                    shop_gen_key = _generation_canonical(suffix)
    shop_gen_node = next((n for n in chain if _is_generation_subcategory(n)), None)
    if shop_gen_node is not None:
        shop_gen_key = _generation_canonical(_generation_label(shop_gen_node), shop_gen_node.code)

    subtree_ids: list = []
    stack = [subcategory.id]
    seen: set = set()
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        subtree_ids.append(current)
        stack.extend(child.id for child in shop_children.get(current, []) if child.id is not None)

    def _scalar(row):
        return row[0] if isinstance(row, tuple) else row

    product_ids: set = set()
    for row in session.exec(
        select(Product.id).where(Product.subcategory_id.in_(subtree_ids))
    ).all():
        product_ids.add(_scalar(row))
    for row in session.exec(
        select(ProductSubcategoryLink.product_id).where(
            ProductSubcategoryLink.subcategory_id.in_(subtree_ids)
        )
    ).all():
        product_ids.add(_scalar(row))

    if not product_ids:
        return {
            "subcategory": {"id": subcategory.id, "name": subcategory.name},
            "section": section_label,
            "subsystem": subsystem_label,
            "schematics": [],
        }

    candidate_ids: set = set()
    for row in session.exec(
        select(SchematicHotspot.schematic_id).where(
            SchematicHotspot.product_id.in_(list(product_ids))
        )
    ).all():
        candidate_ids.add(_scalar(row))
    for hotspot in session.exec(select(SchematicHotspot)).all():
        if not hotspot.variants_json:
            continue
        try:
            variants = json.loads(hotspot.variants_json) or []
        except Exception:
            continue
        if any(
            isinstance(variant, dict) and variant.get("product_id") in product_ids
            for variant in variants
        ):
            candidate_ids.add(hotspot.schematic_id)

    rows = (
        session.exec(
            select(Schematic)
            .where(Schematic.id.in_(list(candidate_ids)))
            .order_by(Schematic.sort_order, Schematic.id)
        ).all()
        if candidate_ids
        else []
    )

    nodes = _epc_all_nodes(session)
    by_id = {item.id: item for item in nodes}
    models_by_id = {m.id: m for m in _epc_models(session)}
    children_map = _epc_children_map(nodes)
    results = []
    for item in rows:
        item_node = by_id.get(item.schematic_node_id)
        eff_node = item_node or _epc_node_by_text_path(item, list(models_by_id.values()), children_map)
        eff_model_obj = models_by_id.get(eff_node.model_id) if eff_node is not None else None
        eff_model_name = (
            (eff_model_obj.name or "").strip() if eff_model_obj is not None
            else _effective_model_name(item, by_id, models_by_id)
        )
        model_obj = models_by_id.get(item_node.model_id) if item_node else None
        has_gens = bool(_epc_generation_nodes(session, item_node.model_id)) if item_node else False
        gen_display = _display_generation_name(item, by_id, has_gens)
        guard_gen = gen_display
        if item_node is None and eff_node is not None:
            eff_chain = _epc_node_chain(eff_node, by_id)
            eff_gen_node = next(
                (n for n in eff_chain if n.parent_id is None and _is_generation_subcategory(n)),
                None,
            )
            if eff_gen_node is not None:
                guard_gen = _generation_label(eff_gen_node)
        if shop_model_key and _norm_key(eff_model_name) != shop_model_key:
            continue
        if shop_gen_key and _generation_canonical(guard_gen) != shop_gen_key:
            continue
        results.append({
            "id": item.id,
            "title": item.title,
            "model": model_obj.name if model_obj else item.model,
            "generation": gen_display,
            "schematic_node_id": item.schematic_node_id,
            "schematic_model_id": item.schematic_model_id,
            "section": item.section,
            "subsystem": item.subsystem,
            "image_url": item.image_url,
            "rotation_deg": item.rotation_deg or 0,
            "hotspots_count": len(item.hotspots or []),
        })

    return {
        "subcategory": {"id": subcategory.id, "name": subcategory.name},
        "section": section_label,
        "subsystem": subsystem_label,
        "schematics": results,
    }


@router.get("/subsystem-info")
def get_subsystem_info(
    model: Optional[str] = None,
    section: Optional[str] = None,
    subsystem: Optional[str] = None,
    session: Session = Depends(get_session)
):
    """Товари підсистеми дерева схем - через хотспоти її схем (product_id).

    Жодного резолву в магазинне дерево за ім'ям: підсистему знаходимо у
    дереві схем, товари беремо з точок схем цього вузла.
    """
    empty = {
        "subcategory_id": None,
        "subcategory_name": None,
        "schematic_node_id": None,
        "product_ids": [],
        "products": [],
    }
    if not subsystem:
        return empty

    wanted_model = _epc_model_by_name(session, model) if model else None
    search_models = [wanted_model] if wanted_model is not None else _epc_models(session)

    target = None
    target_nodes: list = []
    best_score = -1
    for epc_model in search_models:
        if epc_model is None:
            continue
        nodes = session.exec(
            select(SchematicNode).where(SchematicNode.model_id == epc_model.id)
        ).all()
        by_id = {n.id: n for n in nodes}
        children_map = _epc_children_map(nodes)
        candidates = [n for n in nodes if _norm_key(n.name) == _norm_key(subsystem)]
        if section:
            candidates = [
                n for n in candidates
                if n.parent_id and _norm_key(by_id[n.parent_id].name) == _norm_key(section)
            ]
        for candidate in candidates:
            # Одноіменні підсистеми в різних поколіннях: беремо ту, що має схеми.
            subtree = _epc_subtree_ids(candidate.id, children_map)
            score = session.exec(
                select(func.count(Schematic.id)).where(
                    Schematic.schematic_node_id.in_(subtree)
                )
            ).one() or 0
            if score > best_score:
                best_score = score
                target = candidate
                target_nodes = nodes

    if target is None:
        return empty

    children = _epc_children_map(target_nodes)
    node_ids = _epc_subtree_ids(target.id, children)
    schematics = session.exec(
        select(Schematic).where(Schematic.schematic_node_id.in_(node_ids))
    ).all()

    product_ids: list = []
    seen: set = set()
    for schematic in schematics:
        for hotspot in (schematic.hotspots or []):
            pids: list = []
            if hotspot.product_id:
                pids.append(hotspot.product_id)
            if hotspot.variants_json:
                try:
                    for variant in (json.loads(hotspot.variants_json) or []):
                        if isinstance(variant, dict) and variant.get("product_id"):
                            pids.append(variant["product_id"])
                except Exception:
                    pass
            for pid in pids:
                if pid not in seen:
                    seen.add(pid)
                    product_ids.append(pid)

    products = []
    if product_ids:
        by_product_id = {
            prod.id: prod
            for prod in session.exec(select(Product).where(Product.id.in_(product_ids))).all()
        }
        for pid in product_ids[:6]:
            prod = by_product_id.get(pid)
            if prod is None:
                continue
            products.append(ProductRead(
                id=prod.id,
                name=prod.name,
                category=prod.category,
                priceUSD=prod.priceUSD,
                priceUAH=prod.priceUAH,
                image=prod.image,
                description=prod.description,
                inStock=prod.inStock,
                detail_number=prod.detail_number,
                cross_number=prod.cross_number,
                part_type=_resolve_part_type(prod),
                created_at=prod.created_at,
                images=[img.url for img in prod.images] if prod.images else [],
            ))

    return {
        "subcategory_id": None,
        "subcategory_name": target.name,
        "schematic_node_id": target.id,
        "product_ids": product_ids,
        "products": products,
    }


@router.get("/by-product/{product_id}")
def get_schematics_by_product(
    product_id: str,
    session: Session = Depends(get_session)
):
    """Схеми, у яких використовується ця деталь.

    Зворотний бік екосистеми: на сторінці товару показуємо, у яких вузлах
    він стоїть, щоб клієнт міг піти від деталі до схеми.
    """
    # Префільтр по БД, далі точна перевірка JSON — так не тягнемо всі схеми
    hotspots = session.exec(
        select(SchematicHotspot).where(
            (SchematicHotspot.product_id == product_id)
            | (func.coalesce(SchematicHotspot.variants_json, "").like(f"%{product_id}%"))
        )
    ).all()

    def matches(hotspot: SchematicHotspot) -> bool:
        if hotspot.product_id == product_id:
            return True
        if not hotspot.variants_json:
            return False
        try:
            for raw in json.loads(hotspot.variants_json):
                if isinstance(raw, dict) and raw.get("product_id") == product_id:
                    return True
        except Exception:
            return False
        return False

    hits = [h for h in hotspots if matches(h)]
    if not hits:
        return {"schematics": []}

    schematic_ids = {h.schematic_id for h in hits}
    schematics = session.exec(
        select(Schematic).where(Schematic.id.in_(schematic_ids))
    ).all()
    by_id = {s.id: s for s in schematics}

    results = []
    # Одна схема — один рядок: деталь може стояти в кількох точках одного вузла
    # (дві точки №4), але в «Є на схемах» схема не має дублюватись.
    # Бейдж показує найменший номер точки.
    seen_schematics = set()
    for hotspot in sorted(hits, key=lambda h: (h.schematic_id, h.number, h.sort_order)):
        if hotspot.schematic_id in seen_schematics:
            continue
        schematic = by_id.get(hotspot.schematic_id)
        if not schematic:
            continue
        seen_schematics.add(hotspot.schematic_id)
        results.append({
            "schematic_id": schematic.id,
            "title": schematic.title,
            "model": schematic.model,
            "generation": schematic.generation,
            "section": schematic.section,
            "subsystem": schematic.subsystem,
            "image_url": schematic.image_url,
            "rotation_deg": schematic.rotation_deg or 0,
            "number": hotspot.number,
            "part_number": hotspot.part_number,
        })

    return {"schematics": results}


@router.get("/section-options")
def get_section_options(
    category_id: Optional[int] = None,
    generation: Optional[str] = None,
    session: Session = Depends(get_session)
):
    """Розділи й підсистеми для схем — з підкатегорій КАТАЛОГУ.

    Каталог двовимірний: модель → покоління → розділ → підсистема.
    Передано покоління - розділи строго цього покоління (пусте покоління -
    пустий список). generation='' або '__flat__' - плоскі розділи кореня
    без покоління. Без покоління (легасі-виклики) - плоскі розділи кореня.
    Плоскі розділи ніколи не домішуються до покоління автоматично.
    """
    query = select(SchematicNode)
    if category_id:
        query = query.where(SchematicNode.model_id == category_id)
    rows = session.exec(query.order_by(SchematicNode.sort_order.desc(), SchematicNode.id)).all()

    by_id: dict = {item.id: item for item in rows}
    children: dict = {}
    tops: List[Subcategory] = []
    for item in rows:
        if item.parent_id is None:
            tops.append(item)
        else:
            children.setdefault(item.parent_id, []).append(item)

    generation_nodes = sorted(
        [item for item in tops if _is_generation_subcategory(item)],
        key=lambda item: (_year_range_start(item.code) or 0, item.sort_order, item.id or 0),
    )
    has_generations = bool(generation_nodes)
    generations = [item.name for item in generation_nodes]

    selected_generation = None
    if has_generations and generation:
        gen_clean = generation.strip().lower()
        for node in generation_nodes:
            if (
                node.name.strip().lower() == gen_clean
                or _generation_label(node).lower() == gen_clean
                or _generation_key(node.name) == _generation_key(gen_clean)
            ):
                selected_generation = node
                break
        if selected_generation is None:
            for node in generation_nodes:
                if gen_clean in node.name.lower():
                    selected_generation = node
                    break

    sections = []
    generation_children = (
        children.get(selected_generation.id, []) if selected_generation is not None else []
    )

    def _section_entry(section):
        sub_names = []
        for sub in children.get(section.id, []):
            if sub.name not in sub_names:
                sub_names.append(sub.name)
        return {"section": section.name, "subsystems": sub_names, "generations": []}

    flat_tops = [item for item in tops if not _is_generation_subcategory(item)]
    if _is_flat_generation_request(generation):
        # Явно «без поколения»: только плоские разделы корня модели.
        sections = [_section_entry(top) for top in flat_tops]
    elif selected_generation is not None:
        # Строго разделы этого поколения. Пустое поколение - пустой список:
        # плоские разделы ему не принадлежат, пока админ сам не создаст
        # разделы внутри него в каталоге.
        merged = {}
        merged_order = []
        for section in generation_children:
            entry = _section_entry(section)
            key = _norm_key(entry["section"])
            if key not in merged:
                merged[key] = entry
                merged_order.append(key)
            else:
                for sub_name in entry["subsystems"]:
                    if sub_name not in merged[key]["subsystems"]:
                        merged[key]["subsystems"].append(sub_name)
        sections = [merged[key] for key in merged_order]
    else:
        # Поколение не задано (легаси-вызовы): плоские разделы корня.
        sections = [_section_entry(top) for top in flat_tops]

    return {
        "sections": sections,
        "generations": generations,
        "generation": selected_generation.name if selected_generation is not None else None,
    }


@router.get("/meta/filters")
def get_schematic_filters(session: Session = Depends(get_session)):
    schematics = session.exec(select(Schematic)).all()
    models = sorted(list(set(s.model for s in schematics if s.model)))
    # Канонічні дублі («Classic» та «Classic 2017-2023») віддаємо один раз,
    # представником лишається найдовший варіант (з роками періоду).
    merged_generations: dict = {}
    for value in {s.generation for s in schematics if s.generation}:
        key = _generation_canonical(value)
        current = merged_generations.get(key)
        if current is None or len(value) > len(current):
            merged_generations[key] = value
    generations = sorted(merged_generations.values())
    sections = sorted(list(set(s.section for s in schematics if s.section)))
    subsystems = sorted(list(set(s.subsystem for s in schematics if s.subsystem)))
    return {
        "models": models,
        "generations": generations,
        "sections": sections,
        "subsystems": subsystems
    }

# --- Опції «Модель / Покоління» для схем -------------------------------------
# Джерело істини — категорії каталогу (таблиця category). Жодних хардкод-списків
# у фронтенді: і адмінка, і магазин беруть ці опції звідси.
#
# Категорія-варіант (напр. «Model 3 Highland») — це базова модель («Model 3»)
# плюс уточнення покоління. Для таких категорій покоління визначається
# автоматично, тому в редакторі схем воно підставляється й не «висить» окремо.

# Покоління за замовчуванням для категорії, під якою ще немає жодної схеми.
DEFAULT_GENERATION = "Classic"
# Категорії-аксесуари не прив'язані до конкретного авто.
ACCESSORY_GENERATION = "Універсальні"
ACCESSORY_KEYWORDS = ("аксесуар", "аксессуар", "accessor")


def _is_accessory_category(name: str) -> bool:
    low = (name or "").strip().lower()
    return any(keyword in low for keyword in ACCESSORY_KEYWORDS)


def _base_category_name(name: str, all_names: List[str]) -> Optional[str]:
    """Повертає базову категорію, якщо name є її варіантом.

    «Model 3 Highland» → «Model 3»;  «Model 3» → None.
    Беріться найдовший збіг, щоб «Model 3 Highland» не злипалося з «Model».
    """
    low = (name or "").strip().lower()
    if not low:
        return None
    base: Optional[str] = None
    for candidate in all_names:
        cand = (candidate or "").strip()
        if not cand or cand.lower() == low:
            continue
        if low.startswith(cand.lower() + " ") and (base is None or len(cand) > len(base)):
            base = cand
    return base


def _variant_suffixes(base_name: str, all_names: List[str]) -> List[str]:
    """Покоління-варіанти, під які є окремі категорії.

    «Model 3» → ['Highland'],  «Model Y» → ['Juniper'],  «Model 3» (без варіантів) → [].
    """
    base = (base_name or "").strip().lower()
    if not base:
        return []
    suffixes: List[str] = []
    for name in all_names:
        candidate = (name or "").strip()
        if not candidate or candidate.lower() == base:
            continue
        if candidate.lower().startswith(base + " "):
            suffix = candidate[len(base):].strip()
            if suffix and suffix not in suffixes:
                suffixes.append(suffix)
    return suffixes


def _merged_generation_names(session: Session, base_name: str) -> List[str]:
    """Корені дерева схем моделі, що мають дітей (перенесені покоління/розділи)."""
    base = (base_name or "").strip().lower()
    if not base:
        return []
    model = _epc_model_by_name(session, base_name)
    if model is None:
        return []
    tops = session.exec(
        select(SchematicNode).where(
            SchematicNode.model_id == model.id,
            SchematicNode.parent_id.is_(None),
        )
    ).all()
    if not tops:
        return []
    top_ids = [t.id for t in tops]
    kids = session.exec(
        select(SchematicNode).where(SchematicNode.parent_id.in_(top_ids))
    ).all()
    with_kids = {k.parent_id for k in kids}
    return [t.name for t in tops if t.id in with_kids and t.name]


def _owns_name_conditions(
    model_name: str,
    generation: Optional[str],
    all_names: List[str],
    session: Optional[Session] = None,
) -> list:
    """Умови «схема належить САМЕ цій моделі/поколінню».

    «Model 3» і «Model 3 Highland» — це різні категорії каталогу, тому під
    базовою моделлю показуємо лише те, що НЕ належить категоріям-варіантам.
    Без цього схема з Highland «підтягувалась» і на звичайну Model 3.
    """
    model = (model_name or "").strip()
    if not model:
        return []
    conditions = [func.lower(Schematic.model) == model.lower()]
    variant = (generation or "").strip()
    if variant and variant != "Всі покоління":
        conditions.append(_generation_filter_condition(variant))
    else:
        suffixes = _variant_suffixes(model, all_names)
        if session is not None:
            merged = {n.strip().lower() for n in _merged_generation_names(session, model)}
            suffixes = [x for x in suffixes if x.strip().lower() not in merged]
        for suffix in suffixes:
            conditions.append(~func.lower(Schematic.generation).like(f"%{suffix.lower()}%"))
    return conditions


def cascade_category_rename(session: Session, old_name: str, new_name: str) -> int:
    # Дерево схем незалежне від каталогу магазину: перейменування категорії
    # магазину більше НЕ чіпає тексти схем. Повертаємо 0 для сумісності викликів.
    return 0


def cascade_subcategory_rename(session: Session, subcategory: Subcategory, old_name: str, new_name: str) -> int:
    # Дерево схем незалежне від каталогу магазину: перейменування підкатегорії
    # магазину більше НЕ чіпає тексти схем. Повертаємо 0 для сумісності викликів.
    return 0


@router.get("/model-options")
def get_schematic_model_options(session: Session = Depends(get_session)):
    """Опції моделей і поколінь для редактора схем — з ДЕРЕВА СХЕМ.

    Модель дерева схем = окремий пункт зі списком поколінь (вузли дерева
    схем із роками в code). Каталог магазину не читається.
    """
    models = _epc_models(session)
    names = [m.name for m in models if m.name]

    known_generations: dict = {}
    for model_name, generation in session.exec(select(Schematic.model, Schematic.generation)).all():
        if not model_name or not generation:
            continue
        bucket = known_generations.setdefault(model_name.strip().lower(), [])
        if generation not in bucket:
            bucket.append(generation)

    options = []
    for model in models:
        name = (model.name or "").strip()
        if not name:
            continue
        if model.show_in_schematics is False:
            continue
        is_accessory = _is_accessory_category(name)
        gen_nodes = _epc_generation_nodes(session, model)

        def _bound_count() -> int:
            node_ids = [
                n.id for n in session.exec(
                    select(SchematicNode).where(SchematicNode.model_id == model.id)
                ).all()
            ]
            if not node_ids:
                return 0
            return session.exec(
                select(func.count(Schematic.id)).where(
                    Schematic.schematic_node_id.in_(node_ids)
                )
            ).one() or 0

        if is_accessory:
            option = {
                "category": name,
                "category_id": model.id,
                "image": model.image,
                "model": name,
                "generation": ACCESSORY_GENERATION,
                "generations": [ACCESSORY_GENERATION],
                "pinned_generation": True,
                "is_accessory": True,
                "generation_nodes": [],
                "flat_count": None,
                "show_in_schematics": model.show_in_schematics,
            }
            option["schematics_count"] = _bound_count()
            options.append(option)
            continue

        if gen_nodes:
            # Одне покоління - один раз: вузли «Classic» (code «2017-2023»)
            # і «Classic 2017-2023» канонічно однакові, роки беруться з code.
            merged_nodes: dict = {}
            merged_order: list = []
            for node in gen_nodes:
                key = _generation_canonical(node.name, node.code)
                current = merged_nodes.get(key)
                if current is None:
                    merged_nodes[key] = node
                    merged_order.append(key)
                elif _year_range_start(node.code) is not None and _year_range_start(current.code) is None:
                    merged_nodes[key] = node
                elif (
                    _year_range_start(node.code) is None
                    and _year_range_start(current.code) is None
                    and len((node.name or "")) > len((current.name or ""))
                ):
                    merged_nodes[key] = node
            gn = []
            total = 0
            merged_gen_nodes = [merged_nodes[key] for key in merged_order]
            for node in merged_gen_nodes:
                cnt = len(_strict_generation_schematic_ids(session, name, node.name))
                total += cnt
                gn.append({
                    "name": node.name,
                    "label": _generation_label(node),
                    "code": (node.code or "").strip() or _generation_code_from_name(node.name),
                    "subcategory_id": node.id,
                    "node_id": node.id,
                    "year_start": _year_range_start(node.code) or _year_range_start(_generation_code_from_name(node.name)),
                    "year_end": _year_range_end(node.code) or _year_range_end(_generation_code_from_name(node.name)),
                    "count": cnt,
                })
            flat_count = len(_strict_generation_schematic_ids(session, name, FLAT_GENERATION_SENTINEL))
            options.append({
                "category": name,
                "category_id": model.id,
                "image": model.image,
                "model": name,
                "generation": gn[0]["name"] if gn else DEFAULT_GENERATION,
                "generations": [node.name for node in merged_gen_nodes],
                "generation_nodes": gn,
                "flat_count": flat_count,
                "pinned_generation": False,
                "is_accessory": False,
                "schematics_count": total + flat_count,
                "show_in_schematics": model.show_in_schematics,
            })
            continue

        # Модель без вузлів поколінь: покоління беремо з текстів схем,
        # зливаючи канонічні дублі («Classic» + «Classic 2017-2023»).
        raw_generations = [
            g for g in known_generations.get(name.lower(), [])
            if g and g != "Всі покоління"
        ]
        merged_texts: dict = {}
        merged_text_order: list = []
        for g in raw_generations:
            key = _generation_canonical(g)
            current = merged_texts.get(key)
            if current is None:
                merged_texts[key] = g
                merged_text_order.append(key)
            elif len(g) > len(current):
                merged_texts[key] = g
        generations = [merged_texts[key] for key in merged_text_order]
        gn = []
        for g in generations:
            code = _generation_code_from_name(g)
            gn.append({
                "name": g,
                "label": g,
                "code": code,
                "subcategory_id": None,
                "node_id": None,
                "year_start": _year_range_start(code),
                "year_end": _year_range_end(code),
                "count": len(_strict_generation_schematic_ids(session, name, g)),
            })
        flat_count = len(_strict_generation_schematic_ids(session, name, FLAT_GENERATION_SENTINEL))
        options.append({
            "category": name,
            "category_id": model.id,
            "image": model.image,
            "model": name,
            "generation": generations[0] if generations else DEFAULT_GENERATION,
            "generations": generations,
            "generation_nodes": gn,
            "flat_count": flat_count,
            "pinned_generation": False,
            "is_accessory": False,
            "schematics_count": _bound_count(),
            "show_in_schematics": model.show_in_schematics,
        })

    return {"options": options}


@router.get("/tree")
def get_schematic_tree(session: Session = Depends(get_session)):
    """Усе дерево схем одним запитом: моделі + плоскі вузли з parent_id."""
    models = [m for m in _epc_models(session) if m.show_in_schematics is not False]
    nodes = _epc_all_nodes(session)
    by_model: dict = {}
    for n in nodes:
        by_model.setdefault(n.model_id, []).append(n)
    return {
        "models": [
            {
                "id": m.id,
                "name": m.name,
                "image": m.image,
                "sort_order": m.sort_order,
                "show_in_schematics": m.show_in_schematics,
                "nodes": [
                    {
                        "id": n.id,
                        "name": n.name,
                        "code": n.code,
                        "image": n.image,
                        "photo_placement": n.photo_placement or "left",
                        "parent_id": n.parent_id,
                        "model_id": n.model_id,
                        "sort_order": n.sort_order,
                    }
                    for n in by_model.get(m.id, [])
                ],
            }
            for m in models
        ]
    }


@router.post("/tree/models", dependencies=[Depends(get_current_admin)])
async def create_schematic_model(request: Request, session: Session = Depends(get_session)):
    data: dict = {}
    file = None
    if "application/json" in request.headers.get("content-type", ""):
        data = await request.json()
    else:
        form = await request.form()
        data = dict(form)
        raw_file = form.get("file")
        if raw_file is not None and getattr(raw_file, "filename", None):
            file = raw_file
    name = str(data.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Вкажіть назву моделі")
    # Дубль - лише точний збіг назви: префікс існуючої моделі не привід відмовляти.
    if any(_norm_key(m.name) == _norm_key(name) for m in _epc_models(session)):
        raise HTTPException(status_code=400, detail="Модель із такою назвою вже є в дереві схем")
    image_url = data.get("image") or None
    if file is not None:
        _validate_epc_image_bytes(await file.read())
        await file.seek(0)
        image_url = await image_uploader.upload_image(file, folder="tesla-parts/schematic-models")
        if not image_url:
            raise HTTPException(status_code=502, detail="Не вдалося завантажити фото на сервер або обробити його")
    sort_raw = data.get("sort_order")
    show_raw = data.get("show_in_schematics")
    show_value = True
    if show_raw is not None:
        show_value = show_raw is True or str(show_raw).lower() in ("1", "true", "yes", "on")
    model = SchematicModel(
        name=name,
        image=image_url,
        sort_order=int(sort_raw or 0),
        show_in_schematics=show_value,
    )
    session.add(model)
    session.commit()
    session.refresh(model)
    return {"id": model.id, "name": model.name, "image": model.image}


@router.put("/tree/models/{model_id}", dependencies=[Depends(get_current_admin)])
async def update_schematic_model(model_id: int, request: Request, session: Session = Depends(get_session)):
    model = session.get(SchematicModel, model_id)
    if not model:
        raise HTTPException(status_code=404, detail="Модель дерева схем не знайдено")
    data: dict = {}
    file = None
    if "application/json" in request.headers.get("content-type", ""):
        data = await request.json()
    else:
        form = await request.form()
        data = dict(form)
        raw_file = form.get("file")
        if raw_file is not None and getattr(raw_file, "filename", None):
            file = raw_file
    if data.get("name"):
        model.name = str(data["name"]).strip()
    if "sort_order" in data and data.get("sort_order") not in (None, ""):
        model.sort_order = int(data["sort_order"])
    if "show_in_schematics" in data and data.get("show_in_schematics") is not None:
        raw_show = data["show_in_schematics"]
        model.show_in_schematics = raw_show is True or str(raw_show).lower() in ("1", "true", "yes", "on")
    if file is not None:
        _validate_epc_image_bytes(await file.read())
        await file.seek(0)
        uploaded_url = await image_uploader.upload_image(file, folder="tesla-parts/schematic-models")
        if not uploaded_url:
            session.rollback()
            raise HTTPException(status_code=502, detail="Не вдалося завантажити фото на сервер або обробити його")
        model.image = uploaded_url
    elif "image" in data:
        model.image = data.get("image") or None
    session.add(model)
    session.commit()
    session.refresh(model)
    return {"id": model.id, "name": model.name, "image": model.image}


def _delete_schematic_node_map_rows(session: Session, node_ids):
    """Удаляет строки schematic_node_map для узлов - в той же транзакции.

    Таблица schematic_node_map создана только миграцией
    scripts/migrate_epc_tree.py (FK на schematic_nodes.id, NO ACTION),
    в models.py ее нет, create_all ее не создает. Поэтому в sqlite/тестах
    таблицы может не быть - тогда пропуск. В Postgres без очистки карты
    удаление узла или модели падает по FK, хотя схемы уже обнулены.
    Смысл карты - связь магазинного раздела с узлом дерева схем, при
    удалении узла строка карты не нужна, поэтому удаляем, а не обнуляем.
    """
    if not node_ids:
        return
    # Инспектор именно от сессии: inspect(engine) берет отдельное соединение
    # пула, и его возврат/rollback на общем (StaticPool в тестах) соединении
    # откатывал бы уже выполненный UPDATE схем в этой же транзакции.
    if not sa_inspect(session.connection()).has_table("schematic_node_map"):
        return
    for nid in node_ids:
        session.execute(
            text("DELETE FROM schematic_node_map WHERE schematic_node_id = :node_id"),
            {"node_id": nid},
        )


@router.delete("/tree/models/{model_id}", dependencies=[Depends(get_current_admin)])
def delete_schematic_model(model_id: int, session: Session = Depends(get_session)):
    model = session.get(SchematicModel, model_id)
    if not model:
        raise HTTPException(status_code=404, detail="Модель дерева схем не знайдено")
    node_ids = [
        n.id for n in session.exec(
            select(SchematicNode).where(SchematicNode.model_id == model_id)
        ).all()
    ]
    if node_ids:
        # Схеми не блокуємо: вони переходять у «Без категорії».
        session.exec(
            update(Schematic)
            .where(Schematic.schematic_node_id.in_(node_ids))
            .values(schematic_node_id=None)
        )
        _delete_schematic_node_map_rows(session, node_ids)
        nodes = session.exec(select(SchematicNode).where(SchematicNode.model_id == model_id)).all()
        by_id = {n.id: n for n in nodes}

        def depth_of(item) -> int:
            return len(_epc_node_chain(item, by_id))

        try:
            # По одному з flush: пакетний DELETE ламає порядок батьків/дітей (FK).
            for target in sorted(nodes, key=depth_of, reverse=True):
                session.delete(target)
                session.flush()
        except SQLAlchemyError:
            session.rollback()
            raise HTTPException(status_code=400, detail="Не вдалося видалити вузли моделі")
    session.delete(model)
    session.commit()
    return {"ok": True}


@router.post("/tree/models/reorder", dependencies=[Depends(get_current_admin)])
def reorder_schematic_models(payload: List[dict], session: Session = Depends(get_session)):
    updated = 0
    for item in payload:
        model = session.get(SchematicModel, int(item["id"]))
        if not model:
            continue
        model.sort_order = int(item["sort_order"])
        session.add(model)
        updated += 1
    session.commit()
    return {"updated": updated}


# Сентинел верхнего уровня для PUT /tree/nodes/{id}: parent_id=-1 означает
# «поднять узел на верхний уровень модели» (parent_id=None в записи).
# parent_id=None в Form по-прежнему значит «поле не прислали» - такие старые
# запросы родителя не меняют (обратная совместимость редактирования имени/фото).
EPC_ROOT_PARENT_ID_SENTINEL = -1


def _validated_epc_parent(session, model_id: int, parent_id, node_id=None):
    if parent_id is None:
        return None
    parent = session.get(SchematicNode, parent_id)
    if parent is None or parent.model_id != model_id:
        raise HTTPException(status_code=400, detail="Батьківський вузол не належить цій моделі")
    if node_id is not None:
        if parent_id == node_id:
            raise HTTPException(status_code=400, detail="Вузол не може бути своїм батьком")
        nodes = session.exec(select(SchematicNode).where(SchematicNode.model_id == model_id)).all()
        children = _epc_children_map(nodes)
        if parent_id in _epc_subtree_ids(node_id, children):
            raise HTTPException(status_code=400, detail="Не можна перемістити вузол усередину себе самого")
    return parent


def _validate_epc_image_bytes(data: bytes) -> None:
    """Фото вузла має бути справжнім зображенням, інакше - явна помилка, а не тиша."""
    if not data:
        raise HTTPException(status_code=400, detail="Порожній файл фото")
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as im:
            im.load()
            if not im.format:
                raise ValueError("unknown image format")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=400, detail="Файл не є коректним зображенням")

@router.post("/tree/nodes", dependencies=[Depends(get_current_admin)])
async def create_schematic_node(
    model_id: int = Form(...),
    name: str = Form(...),
    code: Optional[str] = Form(None),
    parent_id: Optional[int] = Form(None),
    image: Optional[str] = Form(None),
    photo_placement: Optional[str] = Form(None),
    file: UploadFile = File(None),
    sort_order: Optional[int] = Form(None),
    session: Session = Depends(get_session)
):
    model = session.get(SchematicModel, model_id)
    if not model:
        raise HTTPException(status_code=400, detail="Модель дерева схем не знайдено")
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Вкажіть назву вузла")
    _validated_epc_parent(session, model_id, parent_id)
    clean_placement = _normalize_photo_placement(photo_placement)
    image_url = image
    if file and file.filename:
        _validate_epc_image_bytes(await file.read())
        await file.seek(0)
        image_url = await image_uploader.upload_image(file, folder="tesla-parts/schematic-nodes")
        if not image_url:
            raise HTTPException(status_code=502, detail="Не вдалося завантажити фото на сервер або обробити його")
    if sort_order is None:
        query = select(func.min(SchematicNode.sort_order)).where(SchematicNode.model_id == model_id)
        if parent_id is None:
            query = query.where(SchematicNode.parent_id.is_(None))
        else:
            query = query.where(SchematicNode.parent_id == parent_id)
        min_order = session.exec(query).one()
        sort_order = (min_order - 10) if min_order is not None else 0
    node = SchematicNode(
        model_id=model_id,
        parent_id=parent_id,
        name=clean_name,
        code=(code or None),
        image=image_url,
        photo_placement=(clean_placement or "left"),
        sort_order=sort_order,
    )
    session.add(node)
    session.commit()
    session.refresh(node)
    return {
        "id": node.id, "name": node.name, "code": node.code, "image": node.image,
        "parent_id": node.parent_id, "model_id": node.model_id,
        "photo_placement": node.photo_placement or "left", "sort_order": node.sort_order,
    }


@router.put("/tree/nodes/{node_id}", dependencies=[Depends(get_current_admin)])
async def update_schematic_node(
    node_id: int,
    name: str = Form(...),
    code: Optional[str] = Form(None),
    parent_id: Optional[int] = Form(None),
    image: Optional[str] = Form(None),
    photo_placement: Optional[str] = Form(None),
    file: UploadFile = File(None),
    sort_order: Optional[int] = Form(None),
    target_model_id: Optional[int] = Form(None),
    session: Session = Depends(get_session)
):
    node = session.get(SchematicNode, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Вузол дерева схем не знайдено")
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Вкажіть назву вузла")
    # Перемещение узла: валидируем до любых мутаций, чтобы отказ (400) не
    # оставлял полупримененное имя/code в сессии. parent_id=-1 - сентинел
    # верхнего уровня (см. EPC_ROOT_PARENT_ID_SENTINEL); parent_id=None -
    # поле не прислали, родителя не трогаем.
    # Кросс-модельный перенос (замороженный контракт с фронтом):
    # target_model_id отсутствует или равен текущей модели - старое
    # поведение; другая модель - перенос всего поддерева в целевую,
    # parent_id=-1 = верхний уровень целевой модели.
    target_parent_id = node.parent_id
    parent_changed = False
    cross_model = target_model_id is not None and target_model_id != node.model_id
    subtree_ids = []
    if cross_model:
        if session.get(SchematicModel, target_model_id) is None:
            raise HTTPException(status_code=400, detail="Цільову модель дерева схем не знайдено")
        effective_code = (code or None) if code is not None else node.code
        if _is_generation_code(effective_code):
            raise HTTPException(
                status_code=400,
                detail="Вузол покоління не можна переміщувати між моделями: покоління має лишатися у своїй моделі",
            )
        # Потомки считаем по дереву до переноса (узлы еще в старой модели).
        all_nodes_cross = session.exec(select(SchematicNode)).all()
        subtree_ids = _epc_subtree_ids(node_id, _epc_children_map(all_nodes_cross))
        if parent_id is None or parent_id == EPC_ROOT_PARENT_ID_SENTINEL:
            target_parent_id = None
        else:
            target_parent_id = parent_id
            if target_parent_id in subtree_ids:
                raise HTTPException(
                    status_code=400,
                    detail="Не можна перемістити вузол усередину себе або свого нащадка",
                )
            _validated_epc_parent(session, target_model_id, target_parent_id, node_id=node_id)
        parent_changed = True
        # Коллизия имени у целевого родителя: нормализованное сравнение
        # как везде в файле (_norm_key). Проверяем до любых мутаций.
        dup_query = select(SchematicNode).where(
            SchematicNode.model_id == target_model_id,
            SchematicNode.id != node.id,
        )
        if target_parent_id is None:
            dup_query = dup_query.where(SchematicNode.parent_id.is_(None))
        else:
            dup_query = dup_query.where(SchematicNode.parent_id == target_parent_id)
        for sibling in session.exec(dup_query).all():
            if sibling.id in subtree_ids:
                continue
            if _norm_key(sibling.name) == _norm_key(clean_name):
                raise HTTPException(
                    status_code=400,
                    detail=f"У цільовій моделі вже є вузол з такою назвою: {sibling.name}",
                )
    elif parent_id is not None:
        target_parent_id = None if parent_id == EPC_ROOT_PARENT_ID_SENTINEL else parent_id
        if target_parent_id != node.parent_id:
            parent_changed = True
            if target_parent_id is not None:
                _validated_epc_parent(session, node.model_id, target_parent_id, node_id=node_id)
            effective_code = (code or None) if code is not None else node.code
            if target_parent_id is not None and _is_generation_code(effective_code):
                raise HTTPException(
                    status_code=400,
                    detail="Вузол покоління не можна переміщувати під інший вузол: покоління має лишатися на верхньому рівні моделі",
                )
    node.name = clean_name
    # code оновлюємо лише коли поле справді надіслали: без нього роки покоління
    # не мають затиратися (як у старої помилки з підкатегоріями каталогу).
    if code is not None:
        node.code = code or None
    clean_placement = _normalize_photo_placement(photo_placement)
    if clean_placement is not None:
        node.photo_placement = clean_placement
    if file and file.filename:
        _validate_epc_image_bytes(await file.read())
        await file.seek(0)
        uploaded_url = await image_uploader.upload_image(file, folder="tesla-parts/schematic-nodes")
        if not uploaded_url:
            session.rollback()
            raise HTTPException(status_code=502, detail="Не вдалося завантажити фото на сервер або обробити його")
        node.image = uploaded_url
    elif image is not None:
        node.image = image or None
    if parent_changed:
        if sort_order is None:
            # Без явного sort_order узел встает в конец нового родителя:
            # max(sort_order соседей) + 1, а не тащит старое число с коллизиями.
            # Запрос до смены parent_id: узел еще не в новом списке соседей,
            # себя дополнительно исключаем фильтром.
            siblings_query = select(SchematicNode).where(
                SchematicNode.model_id == (target_model_id if cross_model else node.model_id),
                SchematicNode.id != node.id,
            )
            if target_parent_id is None:
                siblings_query = siblings_query.where(SchematicNode.parent_id.is_(None))
            else:
                siblings_query = siblings_query.where(SchematicNode.parent_id == target_parent_id)
            siblings = session.exec(siblings_query).all()
            node.sort_order = max((s.sort_order or 0 for s in siblings), default=-1) + 1
        node.parent_id = target_parent_id
    if cross_model:
        # Транзакционно в той же сессии: model_id всего поддерева ->
        # целевая; схемы поддерева - schematic_model_id целевая и
        # subcategory_id=None; строки schematic_node_map удаляем.
        # Внутренняя структура и сортировки поддерева не трогаем.
        for sub_id in subtree_ids:
            sub_node = session.get(SchematicNode, sub_id)
            if sub_node is not None:
                sub_node.model_id = target_model_id
                session.add(sub_node)
        if subtree_ids:
            session.exec(
                update(Schematic)
                .where(Schematic.schematic_node_id.in_(subtree_ids))
                .values(schematic_model_id=target_model_id, subcategory_id=None)
            )
            _delete_schematic_node_map_rows(session, subtree_ids)
    if sort_order is not None:
        node.sort_order = sort_order
    session.add(node)
    session.commit()
    session.refresh(node)
    return {
        "id": node.id, "name": node.name, "code": node.code, "image": node.image,
        "parent_id": node.parent_id, "model_id": node.model_id,
        "photo_placement": node.photo_placement or "left", "sort_order": node.sort_order,
    }


@router.delete("/tree/nodes/{node_id}", dependencies=[Depends(get_current_admin)])
def delete_schematic_node(node_id: int, session: Session = Depends(get_session)):
    node = session.get(SchematicNode, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Вузол дерева схем не знайдено")
    nodes = session.exec(select(SchematicNode).where(SchematicNode.model_id == node.model_id)).all()
    children = _epc_children_map(nodes)
    subtree = _epc_subtree_ids(node_id, children)
    # Схеми не блокуємо: прив'язані до піддерева переходять у «Без категорії»,
    # інакше confirm у UI обіцяв би більше, ніж робить бекенд.
    session.exec(
        update(Schematic)
        .where(Schematic.schematic_node_id.in_(subtree))
        .values(schematic_node_id=None)
    )
    # Рядки карти магазинних розділів теж вказують на вузли (FK NO ACTION) -
    # без їх видалення commit падав у 400 на узлах з міграції дерева схем.
    _delete_schematic_node_map_rows(session, subtree)
    by_id = {n.id: n for n in nodes}
    def depth_of(item) -> int:
        return len(_epc_node_chain(item, by_id))
    try:
        # По одному з flush від найглибших: пакетний delete ламає порядок (FK батько/дитина).
        for target in sorted((by_id[i] for i in subtree if i in by_id), key=depth_of, reverse=True):
            session.delete(target)
            session.flush()
        session.commit()
    except SQLAlchemyError:
        session.rollback()
        raise HTTPException(
            status_code=400,
            detail="Не вдалося видалити розділ через зв'язані записи",
        )
    return {"ok": True}


@router.post("/tree/nodes/reorder", dependencies=[Depends(get_current_admin)])
def reorder_schematic_nodes(payload: List[dict], session: Session = Depends(get_session)):
    updated = 0
    for item in payload:
        node = session.get(SchematicNode, int(item["id"]))
        if not node:
            continue
        node.sort_order = int(item["sort_order"])
        session.add(node)
        updated += 1
    session.commit()
    return {"updated": updated}


@router.get("/{schematic_id}", response_model=SchematicRead)
def get_schematic(schematic_id: int, session: Session = Depends(get_session)):
    schematic = session.exec(
        select(Schematic)
        .where(Schematic.id == schematic_id)
        .options(
            selectinload(Schematic.hotspots).selectinload(SchematicHotspot.product).selectinload(Product.images)
        )
    ).first()
    
    if not schematic:
        raise HTTPException(status_code=404, detail="Схему не знайдено")
    
    sorted_hotspots = sorted(schematic.hotspots, key=lambda h: (h.number, h.sort_order))

    # Збираємо всі товари, до яких привʼязані варіанти точок, одним запитом —
    # щоб віддати на фронт актуальні ціни з каталогу.
    variant_product_ids = set()
    for hotspot in sorted_hotspots:
        if not hotspot.variants_json:
            continue
        try:
            for raw in json.loads(hotspot.variants_json):
                if isinstance(raw, dict) and raw.get("product_id"):
                    variant_product_ids.add(raw["product_id"])
        except Exception:
            continue

    products_by_id = {}
    if variant_product_ids:
        rows = session.exec(
            select(Product).where(Product.id.in_(variant_product_ids))
        ).all()
        products_by_id = {row.id: row for row in rows}

    exchange_rate = get_exchange_rate(session)
    formatted_hotspots = [
        _format_hotspot(h, products_by_id, exchange_rate=exchange_rate)
        for h in sorted_hotspots
    ]

    from services.image_dims import image_size  # noqa: WPS433 — ліниво, щоб не тягнути PIL на старті

    size = image_size(schematic.image_url) if schematic.image_url else None

    _subs_by_id = {item.id: item for item in _epc_all_nodes(session)}
    _models_by_id = {item.id: item for item in _epc_models(session)}
    _effective_model = _effective_model_name(schematic, _subs_by_id, _models_by_id)
    _has_generations = bool(
        _effective_model and _catalog_generation_nodes(session, _effective_model)
    )
    return SchematicRead(
        id=schematic.id,
        title=schematic.title,
        model=_effective_model,
        orphan_reason=_orphan_reason(schematic, _subs_by_id, _models_by_id),
        generation=_display_generation_name(schematic, _subs_by_id, _has_generations),
        section=schematic.section,
        subsystem=schematic.subsystem,
        image_url=schematic.image_url,
        sort_order=schematic.sort_order,
        rotation_deg=(schematic.rotation_deg or 0),
        subcategory_id=schematic.schematic_node_id,
        schematic_node_id=schematic.schematic_node_id,
        schematic_model_id=schematic.schematic_model_id,
        created_at=schematic.created_at,
        image_width=size[0] if size else None,
        image_height=size[1] if size else None,
        hotspots=formatted_hotspots
    )

@router.post("", response_model=SchematicRead, dependencies=[Depends(get_current_admin)])
def create_schematic(payload: SchematicCreate, session: Session = Depends(get_session)):
    # TRIM на записі: зайвий пробіл у section/subsystem ламає точний фільтр
    # списку схем на сайті (схема є в адмінці, а сайт дає «Схем не знайдено»).
    # Тільки явна прив'язка. Жодного вгадування за назвами: без id схема
    # створюється як «без категорії» і не показується в каталозі, доки адмін
    # не вкаже вузол.
    subcategory_id = payload.schematic_node_id if payload.schematic_node_id is not None else payload.subcategory_id
    placement = None
    if subcategory_id is not None:
        sub = session.get(SchematicNode, subcategory_id)
        placement = _epc_resolve_placement(
            session, sub,
            {n.id: n for n in _epc_all_nodes(session)},
            {m.id: m for m in _epc_models(session)},
        ) if sub else None
    schematic_model_id = None
    if placement is None and payload.schematic_model_id is not None:
        epc_model = session.get(SchematicModel, payload.schematic_model_id)
        if epc_model is None:
            raise HTTPException(status_code=400, detail="Модель дерева схем не знайдено")
        schematic_model_id = epc_model.id
        placement = {"model": epc_model.name, "generation": "", "section": "", "subsystem": ""}

    schematic = Schematic(
        title=payload.title.strip(),
        model=(placement or {}).get("model") or payload.model.strip(),
        # placement есть - он источник истины, даже если generation=''
        # (плоский узел без поколения не должен получать payload-«Classic»).
        generation=_normalize_generation_name(
            (placement or {}).get("generation") if placement else payload.generation
        ),
        section=((placement or {}).get("section") if placement else (payload.section or "")).strip(),
        subsystem=((placement or {}).get("subsystem") if placement else (payload.subsystem or "")).strip(),
        image_url=payload.image_url,
        schematic_node_id=subcategory_id,
        schematic_model_id=schematic_model_id,
        sort_order=payload.sort_order,
        rotation_deg=payload.rotation_deg,
    )
    session.add(schematic)
    session.commit()
    session.refresh(schematic)
    
    for h in payload.hotspots:
        hotspot = SchematicHotspot(
            schematic_id=schematic.id,
            number=h.number,
            x=h.x,
            y=h.y,
            part_number=h.part_number,
            name=h.name,
            product_id=h.product_id,
            variants_json=h.variants_json,
            sort_order=h.sort_order
        )
        session.add(hotspot)
    
    session.commit()
    return get_schematic(schematic.id, session)

@router.put("/{schematic_id}", response_model=SchematicRead, dependencies=[Depends(get_current_admin)])
def update_schematic(schematic_id: int, payload: SchematicUpdate, session: Session = Depends(get_session)):
    schematic = session.get(Schematic, schematic_id)
    if not schematic:
        raise HTTPException(status_code=404, detail="Схему не знайдено")
    
    if payload.title is not None:
        schematic.title = payload.title.strip()
    if payload.model is not None:
        schematic.model = payload.model.strip()
    if payload.generation is not None:
        schematic.generation = _normalize_generation_name(payload.generation)
    if payload.section is not None:
        schematic.section = (payload.section or '').strip()
    if payload.subsystem is not None:
        schematic.subsystem = (payload.subsystem or '').strip()
    if payload.image_url is not None:
        schematic.image_url = payload.image_url
    # Pydantic v2 не відрізняє «поле не передали» від «передали null», тому
    # дивимось model_fields_set: адмінка надсилає subcategory_id завжди, і
    # null означає «без категорії», а не «не змінювати».
    bound_provided = bool({"subcategory_id", "schematic_node_id", "schematic_model_id"} & getattr(payload, "model_fields_set", set()))
    _bound_node_id = payload.schematic_node_id if payload.schematic_node_id is not None else payload.subcategory_id
    _bound_model_id = payload.schematic_model_id
    if bound_provided and _bound_node_id is None and _bound_model_id is None:
        schematic.schematic_node_id = None
        schematic.schematic_model_id = None
    elif _bound_model_id is not None and _bound_node_id is None:
        # Схема прямо на моделі: без вузла покоління/розділу.
        epc_model = session.get(SchematicModel, _bound_model_id)
        if not epc_model:
            raise HTTPException(status_code=400, detail="Модель дерева схем не знайдено")
        schematic.schematic_node_id = None
        schematic.schematic_model_id = epc_model.id
        schematic.model = epc_model.name
        schematic.generation = ""
        schematic.section = ""
        schematic.subsystem = ""
    elif _bound_node_id is not None:
        # Явна прив'язка - джерело істини: шлях (модель/покоління/розділ/
        # підсистема) перераховується з каталогу, щоб після перенесення вузла
        # схема не «висіла» в старій категорії.
        sub = session.get(SchematicNode, _bound_node_id)
        if not sub:
            raise HTTPException(status_code=400, detail="Підкатегорію не знайдено")
        schematic.schematic_node_id = sub.id
        schematic.schematic_model_id = None
        placement = _epc_resolve_placement(
            session, sub,
            {n.id: n for n in _epc_all_nodes(session)},
            {m.id: m for m in _epc_models(session)},
        )
        if placement:
            schematic.model = placement["model"]
            schematic.generation = placement["generation"]
            schematic.section = placement["section"]
            schematic.subsystem = placement["subsystem"]
    # Прив'язку не чіпали, але вона є: шлях завжди перераховується з каталогу.
    # Ручна правка section/subsystem у формі не може розійтися з вузлом.
    if not bound_provided and schematic.schematic_node_id is not None:
        sub = session.get(SchematicNode, schematic.schematic_node_id)
        placement = _epc_resolve_placement(
            session, sub,
            {n.id: n for n in _epc_all_nodes(session)},
            {m.id: m for m in _epc_models(session)},
        ) if sub else None
        if placement:
            schematic.model = placement["model"]
            schematic.generation = placement["generation"]
            schematic.section = placement["section"]
            schematic.subsystem = placement["subsystem"]
    if not bound_provided and schematic.schematic_model_id is not None and schematic.schematic_node_id is None:
        epc_model = session.get(SchematicModel, schematic.schematic_model_id)
        if epc_model:
            schematic.model = epc_model.name
            schematic.generation = ""
            schematic.section = ""
            schematic.subsystem = ""
    if payload.sort_order is not None:
        schematic.sort_order = payload.sort_order
    if payload.rotation_deg is not None:
        schematic.rotation_deg = payload.rotation_deg
        
    session.add(schematic)
    session.commit()
    
    # If hotspots were provided, replace them
    if payload.hotspots is not None:
        existing_hotspots = session.exec(
            select(SchematicHotspot).where(SchematicHotspot.schematic_id == schematic_id)
        ).all()
        for eh in existing_hotspots:
            session.delete(eh)
        session.commit()
        
        for h in payload.hotspots:
            hotspot = SchematicHotspot(
                schematic_id=schematic.id,
                number=h.number,
                x=h.x,
                y=h.y,
                part_number=h.part_number,
                name=h.name,
                product_id=h.product_id,
                variants_json=h.variants_json,
                sort_order=h.sort_order
            )
            session.add(hotspot)
        session.commit()
        
    return get_schematic(schematic.id, session)

@router.delete("/{schematic_id}", dependencies=[Depends(get_current_admin)])
def delete_schematic(schematic_id: int, session: Session = Depends(get_session)):
    schematic = session.get(Schematic, schematic_id)
    if not schematic:
        raise HTTPException(status_code=404, detail="Схему не знайдено")
    session.delete(schematic)
    session.commit()
    return {"message": "Схему успішно видалено"}

@router.post("/upload-image-url", dependencies=[Depends(get_current_admin)])
async def upload_schematic_image_from_url(payload: dict):
    """Бере креслення за посиланням (напр. з EPC Tesla) і зберігає оригінал.

    Корисно, коли треба велика картинка для глибокого наближення на сайті.
    """
    url = (payload or {}).get("url", "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="Не вказано посилання")

    result = await image_uploader.upload_from_url(url, folder="tesla-parts/schematics")
    if not result:
        blocked = "tesla.com" in url.lower()
        detail = (
            "Сервер джерела блокує автоматичне завантаження (403) — так робить epc.tesla.com. "
            "Скопіюйте картинку в браузері (правою кнопкою → «Копіювати зображення») і вставте "
            "її в адмінці через ⌘V / Ctrl+V, або збережіть файл і завантажте його."
            if blocked
            else "Не вдалося завантажити зображення за посиланням — перевірте, що це пряме посилання на картинку."
        )
        raise HTTPException(status_code=400, detail=detail)
    return result


@router.post("/reorder", dependencies=[Depends(get_current_admin)])
def reorder_schematics(
    request: dict,
    session: Session = Depends(get_session)
):
    """Порядок схем у списку (як у каталозі).

    Приймає {"schematic_ids": [...]} у тому порядку, у якому схеми мають
    показуватись у магазині, і проставляє sort_order за індексом.
    """
    ids = request.get("schematic_ids") or []
    if not ids:
        return {"message": "Нічого змінювати", "updated": 0}

    schematics = session.exec(
        select(Schematic).where(col(Schematic.id).in_([int(i) for i in ids]))
    ).all()
    by_id = {item.id: item for item in schematics}

    updated = 0
    for index, schematic_id in enumerate(ids):
        item = by_id.get(int(schematic_id))
        if not item:
            continue
        item.sort_order = index
        session.add(item)
        updated += 1
    session.commit()
    return {"message": "Порядок схем збережено", "updated": updated}


@router.post("/upload-image", dependencies=[Depends(get_current_admin)])
async def upload_schematic_image(file: UploadFile = File(...)):
    url = await image_uploader.upload_image(file, folder="tesla-parts/schematics")
    if not url:
        raise HTTPException(status_code=500, detail="Помилка завантаження зображення")
    return {"image_url": url}
