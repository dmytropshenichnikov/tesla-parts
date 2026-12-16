import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus,
  Trash2,
  Edit2,
  Save,
  ArrowLeft,
  Upload,
  Layers,
  MapPin,
  CheckCircle2,
  AlertCircle,
  Search,
  ExternalLink,
  DollarSign,
  Target,
  Info,
  X,
  Check,
  Link as LinkIcon,
  Unlink,
  Package,
  Sparkles,
  Copy,
  GripVertical,
  RotateCcw,
  RotateCw,
  ArrowUp,
  ArrowDown,
  Link2,
  ImagePlus,
  ChevronDown,
  ChevronRight,
  Folder,
  Move
} from 'lucide-react';
import { api } from '../services/api';
import { Schematic, SchematicSummary, SchematicHotspot, HotspotVariant, Product, Subcategory, SchematicModelOption, SchematicSectionOption, SchematicTreeModel, SchematicTreeNode, CatalogTreeCategory } from '../types';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000';
// Дерево схем будується з каталогу (бекенд: services/schematic_tree_sync.py).
// Ручне редагування дерева вимкнене: структуру змінюють у «Категоріях».
const TREE_FROM_CATALOG = true;
const TREE_FROM_CATALOG_MSG = 'Структура схем береться з каталогу. Змінюйте її в розділі «Категорії».';

// Службове значення фільтра: запит без model/generation (include_all=true).
// Потрібне, щоб знайти схеми, чий шлях у каталозі не збігається з жодною моделлю.
const ALL_MODELS_KEY = '__all_models__';

/**
 * Єдине правило покоління за code вузла (синхронно з бекендом і вітриною):
 * код починається з року 19xx/20xx, далі дефіс або три крапки - закритий
 * ('2015 - 2021', '2027-2030') і відкритий ('2024-', '2025 -', '2025 - ...',
 * '2025...') діапазон. Окремий рік без дефіса і крапок ('2025'), '1111',
 * '39' і порожній код поколінням НЕ є.
 */
const GENERATION_CODE_RE = /^\s*(?:19|20)\d{2}\s*(?:-|\.\.\.)/;
const isGenerationCode = (code?: string | null): boolean => GENERATION_CODE_RE.test(code || '');
/** Відкритий кінець діапазону для сортування - далеке майбутнє. */
const OPEN_END_YEAR = 9999;
/** Роки з code покоління; NaN не повертаємо ніколи. */
const parseGenerationYears = (
  code?: string | null
): { start: number | null; end: number | null } => {
  const m = /^\s*((?:19|20)\d{2})\s*(?:-|\.\.\.)\s*((?:19|20)\d{2})?/.exec(code || '');
  if (!m) return { start: null, end: null };
  const start = Number.parseInt(m[1], 10);
  const end = m[2] ? Number.parseInt(m[2], 10) : OPEN_END_YEAR;
  return {
    start: Number.isFinite(start) ? start : null,
    end: Number.isFinite(end) ? end : OPEN_END_YEAR,
  };
};
/** Роки з назви схеми (напр. «Декоративні накладки (2016 - 2021)») - те саме єдине правило, без прив'язки до початку рядка. */
const parseTitleYears = (
  title?: string | null
): { start: number; end: number; label: string } | null => {
  const m = /((?:19|20)\d{2})\s*(?:-|\.\.\.)\s*((?:19|20)\d{2})?/.exec(title || '');
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  if (!Number.isFinite(start)) return null;
  const end = m[2] ? Number.parseInt(m[2], 10) : OPEN_END_YEAR;
  return {
    start,
    end: Number.isFinite(end) ? end : OPEN_END_YEAR,
    label: m[2] ? `${start} - ${m[2]}` : `${start} - ...`,
  };
};
/** Кореневий вузол дерева з кодом покоління. */
const isGenerationTreeNode = (node: {
  parent_id?: number | null;
  code?: string | null;
}): boolean => (node.parent_id ?? null) === null && isGenerationCode(node.code);
/** Пункт списку поколінь: бекендні generation_nodes або зібраний на місці варіант. */
type GenerationOptionItem = NonNullable<SchematicModelOption['generation_nodes']>[number];

const InfoTooltip: React.FC<{ text: string }> = ({ text }) => {
  const [show, setShow] = useState(false);
  return (
    <span className="relative inline-flex items-center ml-1.5 align-middle">
      <button
        type="button"
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
        onClick={(e) => {
          e.preventDefault();
          setShow(!show);
        }}
        className="text-gray-400 hover:text-red-600 transition-colors p-0.5 rounded-full hover:bg-gray-100 cursor-pointer"
        aria-label="Інформація"
      >
        <Info size={13} />
      </button>
      {show && (
        <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-72 p-3 bg-gray-950 text-white text-[11px] font-manrope font-normal normal-case rounded-xl shadow-2xl z-50 pointer-events-none leading-relaxed border border-gray-800 animate-in fade-in zoom-in-95 duration-150">
          <span className="relative z-10 block text-gray-200">{text}</span>
          <span className="absolute left-1/2 -translate-x-1/2 top-full w-0 h-0 border-x-5 border-x-transparent border-t-5 border-t-gray-950" />
        </span>
      )}
    </span>
  );
};

/** Скільки пікселів курсор має відійти, щоб це вважалось перетягуванням, а не кліком. */
const DRAG_THRESHOLD_PX = 5;

/**
 * Поворот полотна схеми (rotation_deg). Координати хотспотів у БД і в стані
 * редактора завжди лежать у КАНОНІЧНІЙ (неповернутій) системі 0-100 x 0-100.
 * На полотні картинка разом із пінами-дітьми повертається CSS rotate(), а
 * піни-вертикалі отримують контр-поворот, щоб цифри лишались прямими.
 * Перерахунок канонічна <-> дисплейна точка (відсотки, поворот за годинниковою):
 * - 0:   display = (x, y);           canonical = (dx, dy)
 * - 90:  display = (100-y, x);       canonical = (dy, 100-dx)
 * - 180: display = (100-x, 100-y);   canonical = (100-dx, 100-dy)
 * - 270: display = (y, 100-x);       canonical = (100-dy, dx)
 * Формули працюють у нормованих відсотках: при 90/270 сторони боксу міняються
 * місцями, тому частка вздовж однієї осі переходить у частку вздовж іншої.
 */
type RotationDeg = 0 | 90 | 180 | 270;

const normalizeRotationDeg = (value?: number | string | null): RotationDeg => {
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) return 0;
  const normalized = ((Math.round(num) % 360) + 360) % 360;
  return normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
};

const canonicalToDisplayPoint = (x: number, y: number, deg: RotationDeg): { x: number; y: number } => {
  if (deg === 90) return { x: 100 - y, y: x };
  if (deg === 180) return { x: 100 - x, y: 100 - y };
  if (deg === 270) return { x: y, y: 100 - x };
  return { x, y };
};

const displayToCanonicalPoint = (dx: number, dy: number, deg: RotationDeg): { x: number; y: number } => {
  if (deg === 90) return { x: dy, y: 100 - dx };
  if (deg === 180) return { x: 100 - dx, y: 100 - dy };
  if (deg === 270) return { x: 100 - dy, y: dx };
  return { x: dx, y: dy };
};

/**
 * Розміщення фото вузла (photo_placement з API). Маппинг режимів:
 * - left (і відсутнє/невідоме значення) - поточна поведінка: фото зліва від назви;
 * - none - без фото взагалі (і без плейсхолдера);
 * - right - фото справа від назви, перед кнопками дій;
 * - top/bottom - мініатюра того самого розміру над/під рядком з назвою;
 * - photo - великий фотоблок на всю ширину панелі над рядком з назвою.
 */
type PhotoPlacement = 'photo' | 'none' | 'left' | 'right' | 'top' | 'bottom';

const resolvePhotoPlacement = (value?: string | null): PhotoPlacement => {
  return value === 'photo' || value === 'none' || value === 'right' || value === 'top' || value === 'bottom'
    ? value
    : 'left';
};

/**
 * Незбережена чернетка схеми в localStorage.
 * Якщо сесія обірвалась або вкладка закрилась — роботу можна відновити.
 */
const DRAFT_PREFIX = 'schematicDraft:';
/** Пункт списку, який перемикає на ручне введення */
const CUSTOM_OPTION = '__custom__';
const draftKeyFor = (id?: number) => `${DRAFT_PREFIX}${id && id > 0 ? id : 'new'}`;

/**
 * Моделі та покоління більше не дублюються тут хардкодом — вони приходять
 * з категорій каталогу через `/schematics/model-options`. Так адмінка,
 * магазин і каталог завжди показують один і той самий набір.
 */
const pickDefaultOption = (options: SchematicModelOption[]): SchematicModelOption | null => {
  if (options.length === 0) return null;
  return (
    options.find((o) => o.category.toLowerCase() === 'model 3 highland') ||
    options[0]
  );
};

/** Знаходить категорію, під якою збережено схему (модель + покоління). */
const resolveOption = (
  options: SchematicModelOption[],
  model?: string,
  generation?: string,
  generationsOf: (o: SchematicModelOption) => string[] = (o) => o.generations || []
): SchematicModelOption | null => {
  if (!model || options.length === 0) return null;
  const sameModel = options.filter((o) => o.model.toLowerCase() === model.toLowerCase());
  if (sameModel.length === 0) return null;
  if (generation) {
    // Спершу конкретна категорія-варіант (напр. «Model 3 Highland»)
    const variant = sameModel.find(
      (o) => o.category !== o.model && generationsOf(o).includes(generation)
    );
    if (variant) return variant;
    const byList = sameModel.find((o) => generationsOf(o).includes(generation));
    if (byList) return byList;
  }
  return sameModel.find((o) => o.category === o.model) || sameModel[0];
};

/** «1 точка / 2 точки / 5 точок» — щоб у картках не було «1 точок» */
const pluralPoints = (n: number) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} точка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} точки`;
  return `${n} точок`;
};

/** «1 покоління / 2 покоління / 5 поколінь», «1 розділ / 2 розділи / 5 розділів» */
const pluralWord = (n: number, one: string, few: string, many: string) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
};

export const SchematicManager: React.FC = () => {
  const [schematics, setSchematics] = useState<SchematicSummary[]>([]);
  // Перетягування карток схем — порядок як у каталозі
  const [dragSchemeId, setDragSchemeId] = useState<number | null>(null);
  const [dragSchemeOverId, setDragSchemeOverId] = useState<number | null>(null);
  // Час завершення перетягування картки: клік одразу після dragend - ще не відкриття
  const schemeDragEndedAt = useRef(0);
  // Захист від гонки відповідей списку схем: монотонний seq останнього
  // запиту + AbortController попереднього. Пізня відповідь не перетирає
  // панель після швидких кліків по дереву.
  const schematicsLoadSeqRef = useRef(0);
  const schematicsAbortRef = useRef<AbortController | null>(null);
  // Перетягування варіантів (товарів) всередині вузла: у вузлі їх буває
  // десятки, і клацати стрілками «вгору/вниз» — довго.
  const [dragVariantIdx, setDragVariantIdx] = useState<number | null>(null);
  const [dragVariantOverIdx, setDragVariantOverIdx] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Тости закриваються самі: застаріле «розділ видалено» не має висіти хвилинами.
  useEffect(() => {
    if (!successMsg) return;
    const timer = window.setTimeout(() => setSuccessMsg(null), 4500);
    return () => window.clearTimeout(timer);
  }, [successMsg]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 9000);
    return () => window.clearTimeout(timer);
  }, [error]);

  // Filter state for list
  const [filterModel, setFilterModel] = useState<string>(ALL_MODELS_KEY);
  // Шлях до схеми такий самий, як у каталозі: авто → розділ → підсистема → схема.
  // Розділи й підсистеми беремо з підкатегорій каталогу обраної категорії.
  const [filterGeneration, setFilterGeneration] = useState<string>('');
  // «Без категорії»: схема існує, але її шляху немає в каталозі (або назви не
  // збіглись). Такі схеми не видно у фільтрі моделі — потрібен окремий режим.
  const [filterOrphans, setFilterOrphans] = useState(false);
  // Явно обраний кліком вузол дерева схем - лише він отримує червону
  // підсвітку рядка. Автопідставлене покоління при розкритті моделі
  // підсвіткою не вважається вибором.
  const [selectedTreeNodeId, setSelectedTreeNodeId] = useState<number | null>(null);
  // Схеми без прив'язки до каталогу - видимий список попереджень над списком.
  const [orphanSchematics, setOrphanSchematics] = useState<SchematicSummary[]>([]);
  // Пікер переміщення схеми в інший вузол дерева.
  const [moveTargetSchematic, setMoveTargetSchematic] = useState<SchematicSummary | null>(null);
  const [moveQuery, setMoveQuery] = useState('');
  const [moveSelectedNodeId, setMoveSelectedNodeId] = useState<number | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  // Warn перед переміщенням схеми в інше покоління, ніж роки в її назві.
  const [moveWarn, setMoveWarn] = useState<{
    title: string;
    yearsLabel: string;
    generationLabel: string;
    targetLabel: string;
  } | null>(null);
  // Переміщення РОЗДІЛУ (вузла дерева) під іншого батька: вибраний вузол,
  // id нового батька (-1 - верхній рівень моделі) і підсвітка переміщеного
  // рядка після збереження.
  const [reparentNode, setReparentNode] = useState<SchematicTreeNode | null>(null);
  const [reparentTargetModelId, setReparentTargetModelId] = useState<number | null>(null);
  const [reparentCrossAck, setReparentCrossAck] = useState(false);
  const [reparentQuery, setReparentQuery] = useState('');
  const [reparentSelectedParentId, setReparentSelectedParentId] = useState<number | null>(null);
  const [reparentBusy, setReparentBusy] = useState(false);
  const [reparentError, setReparentError] = useState<string | null>(null);
  const [reparentHighlightId, setReparentHighlightId] = useState<number | null>(null);
  // Жовта підсвітка переміщеного рядка живе лише 6 секунд і знімається
  // вручну кліком по дереву - один таймер на компонент, повторне
  // переміщення скидає попередній і ставить новий.
  const reparentHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearReparentHighlight = () => {
    if (reparentHighlightTimerRef.current != null) {
      clearTimeout(reparentHighlightTimerRef.current);
      reparentHighlightTimerRef.current = null;
    }
    setReparentHighlightId(null);
  };
  const scheduleReparentHighlight = (id: number) => {
    if (reparentHighlightTimerRef.current != null) {
      clearTimeout(reparentHighlightTimerRef.current);
    }
    setReparentHighlightId(id);
    reparentHighlightTimerRef.current = setTimeout(() => {
      reparentHighlightTimerRef.current = null;
      setReparentHighlightId(null);
    }, 6000);
  };
  useEffect(
    () => () => {
      if (reparentHighlightTimerRef.current != null) {
        clearTimeout(reparentHighlightTimerRef.current);
      }
    },
    []
  );
  const [filterSection, setFilterSection] = useState<string>('');
  const [filterSubsystem, setFilterSubsystem] = useState<string>('');
  const [filterSections, setFilterSections] = useState<SchematicSectionOption[]>([]);
  // «Показати всі схеми розділу» — інакше список схем з'являється лише після
  // вибору підсистеми, щоб випадково не змінити порядок усіх схем
  const [showAllOfSection, setShowAllOfSection] = useState(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Моделі/покоління — з категорій каталогу (єдине джерело істини)
  const [modelOptions, setModelOptions] = useState<SchematicModelOption[]>([]);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  // Категорія, обрана у формі (назва категорії, а не значення schematic.model)
  const [formCategory, setFormCategory] = useState<string>('');

  // Editing state
  const [editingSchematic, setEditingSchematic] = useState<Schematic | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  // Selected hotspot for editing
  const [selectedHotspotIdx, setSelectedHotspotIdx] = useState<number | null>(null);

  // Reposition mode and Drag state for Hotspot Pins
  const [isRepositioningMode, setIsRepositioningMode] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const hasDragged = useRef<boolean>(false);
  // Зсув курсора відносно центру піна на момент натискання
  const pinDragOffset = useRef<{ dx: number; dy: number } | null>(null);

  // Область пошуку товарів у виборі: точний вузол схеми / уся модель / весь каталог
  const [pickerScope, setPickerScope] = useState<'node' | 'model' | 'all'>('node');
  const [onlyInStock, setOnlyInStock] = useState(true);
  // Товари точок схем поточної підсистеми (product_id) - ними звужуємо пикер
  const [schemeProductIds, setSchemeProductIds] = useState<string[]>([]);
  // Явна прив'язка схеми до вузла дерева схем (schematic_node_id).
  // null — не прив'язувати явно, бекенд спробує визначити за назвами.
  const [formSubcategoryId, setFormSubcategoryId] = useState<number | null>(null);

  // Структура каталогу: id підкатегорії → id категорії (моделі) і назад.
  // Саме вона робить фільтр товарів точним, а не по вільному тексту `category`.
  const [catalogTree, setCatalogTree] = useState<CatalogTreeCategory[]>([]);
  // Окреме дерево схем (не каталог магазину): моделі + вузли для EPC-панелі
  // і прив'язки схем. catalogTree лишається лише для розміщення товарів.
  const [schematicTreeModels, setSchematicTreeModels] = useState<SchematicTreeModel[]>([]);

  // Керування деревом підкатегорій обраної моделі в EPC: створення,
  // перейменування, порядок і фото вузлів (ті самі endpoint-и, що й
  // розділ «Категорії»).
  const [showCategoryTree, setShowCategoryTree] = useState(false);
  // Згорнуті гілки дерева схем поточної моделі. null = збереженого вибору ще
  // немає: за замовчуванням усе закрито, видно лише кореневі вузли.
  // Стан згортання дерева прив'язаний до моделі: ids=null означає повністю
  // закрите дерево. Стан для іншої моделі не застосовується - при вході в
  // дерево будь-якої моделі всі вузли закриті, збережень у storage немає.
  const [collapsedByModel, setCollapsedByModel] = useState<{
    modelId: number | null;
    ids: number[] | null;
  }>({ modelId: null, ids: null });
  const [dragNodeId, setDragNodeId] = useState<number | null>(null);
  const [dragNodeOverId, setDragNodeOverId] = useState<number | null>(null);
  const [treeBusyId, setTreeBusyId] = useState<number | null>(null);
  const [editingSubId, setEditingSubId] = useState<number | null>(null);
  const [editingSubName, setEditingSubName] = useState('');
  // undefined - форму створення закрито, null - новий вузол верхнього
  // рівня, число - новий вузол усередині цього id.
  const [creatingUnder, setCreatingUnder] = useState<number | null | undefined>(undefined);
  const [newSubName, setNewSubName] = useState('');
  const [newSubCode, setNewSubCode] = useState('');
  const [showModelForm, setShowModelForm] = useState(false);
  const [newModelName, setNewModelName] = useState('');
  const [newModelPhoto, setNewModelPhoto] = useState<File | null>(null);
  const [editingModel, setEditingModel] = useState<SchematicTreeModel | null>(null);
  const [modelFormName, setModelFormName] = useState('');
  const [modelFormPhoto, setModelFormPhoto] = useState<File | null>(null);
  const [modelFormPreview, setModelFormPreview] = useState<string | null>(null);
  const [modelFormError, setModelFormError] = useState<string | null>(null);
  const [modelSaving, setModelSaving] = useState(false);
  // Лендинг моделей строками (як «Категорії»): перетягування і зайнятий рядок.
  const [dragModelId, setDragModelId] = useState<number | null>(null);
  const [dragModelOverId, setDragModelOverId] = useState<number | null>(null);
  // Інлайн-аккордеон лендингу: модель, чиє дерево розкрито під її рядком.
  const [expandedModelName, setExpandedModelName] = useState<string | null>(null);
  // Модель, обрана кліком по назві рядка лендингу (без розкриття акордеона):
  // рядки лендингу лишаються видимими, шеврон моделі не повернутий.
  const [selectedLandingModelName, setSelectedLandingModelName] = useState<string | null>(null);
  const [modelRowBusyId, setModelRowBusyId] = useState<number | null>(null);
  const [editingNode, setEditingNode] = useState<SchematicTreeNode | null>(null);
  const [nodeFormName, setNodeFormName] = useState('');
  const [nodeFormCode, setNodeFormCode] = useState('');
  const [nodeFormPhoto, setNodeFormPhoto] = useState<File | null>(null);
  const [nodeFormPlacement, setNodeFormPlacement] = useState<PhotoPlacement>('left');
  const [nodeFormPreview, setNodeFormPreview] = useState<string | null>(null);
  const [nodeFormError, setNodeFormError] = useState<string | null>(null);
  const [nodeSaving, setNodeSaving] = useState(false);

  /** Варіанти прив'язки: категорія → покоління → розділ → підсистема. */
    const subcategoryBindingOptions = useMemo(() => {
    const options: { id: number; label: string }[] = [];
    for (const model of schematicTreeModels) {
      const subs = model.nodes || [];
      const byParent = new Map<number | null, typeof subs>();
      for (const sub of subs) {
        const key = sub.parent_id ?? null;
        const bucket = byParent.get(key) || [];
        bucket.push(sub);
        byParent.set(key, bucket);
      }
      const walk = (parentId: number | null, path: string[]) => {
        for (const node of byParent.get(parentId) || []) {
          const label = [...path, node.name].join(' → ');
          // Вузол покоління (Classic 2012-2016, Highland 2024 - ...) не є
          // розділом схеми і в прив'язці не бере участі. Усі інші вузли -
          // розділи й підсистеми - доступні незалежно від глибини: у Model S
          // розділи лежать на верхньому рівні, у Model 3 - під поколінням.
          const isGeneration =
            node.parent_id == null && isGenerationCode(node.code);
          if (isGeneration) {
            options.push({
              id: node.id,
              label: `${label} (саме покоління, без розділу)`,
            });
          } else {
            const hasChildren = (byParent.get(node.id) || []).length > 0;
            options.push({
              id: node.id,
              label: hasChildren ? `${label} (розділ)` : label,
            });
          }
          walk(node.id, [...path, node.name]);
        }
      };
      options.push({
        id: -model.id,
        label: `${model.name} (сама модель, без покоління)`,
      });
      walk(null, [model.name]);
    }
    return options;
  }, [schematicTreeModels]);

    /** id підкатегорії → місце в каталозі (модель, розділ, підсистема) */
  const subcategoryIndex = useMemo(() => {
    const byId = new Map<
      number,
      {
        categoryId: number;
        categoryName: string;
        name: string;
        parentId: number | null;
        code: string;
      }
    >();
    for (const category of catalogTree) {
      for (const sub of category.subcategories || []) {
        byId.set(sub.id, {
          categoryId: category.id,
          categoryName: category.name,
          name: sub.name,
          parentId: sub.parent_id ?? null,
          code: sub.code || '',
        });
      }
    }
    return byId;
  }, [catalogTree]);

  /**
   * Покоління схеми ('Classic', 'Refresh', 'Classic 2012-2016'...) → підкатегорія-
   * покоління в каталозі тієї самої моделі. Покоління - підкатегорія ВЕРХНЬОГО
   * рівня з кодом-роками («Classic» 2012-2016, «Refresh» 2016-2021,
   * «Lazarus (P3)» 2025 - ...). Бекенд віддає покоління схеми разом із роками
   * («Classic 2012-2016»), тому порівнюємо нормалізовані назви й допускаємо
   * роки з обох боків: «Lazarus» знаходить «Lazarus (P3)», а «Classic 2012-2016»
   * - вузол «Classic». null - покоління в дереві не знайдено: пікер лишається
   * з фільтром лише за моделлю (як було), а мітка каже про це прямо.
   */
  const schematicGenerationNode = useMemo(() => {
    if (!editingSchematic) return null;
    const normalize = (value?: string) =>
      (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const wantedGeneration = normalize(editingSchematic.generation);
    if (!wantedGeneration) return null;
    const wantedModel = normalize(formCategory || editingSchematic.model);
    if (!wantedModel) return null;
    const modelCategories = catalogTree.filter(
      (category) => normalize(category.name) === wantedModel
    );
    const pools = modelCategories.length > 0 ? modelCategories : catalogTree;
    let best: { sub: Subcategory; score: number } | null = null;
    for (const category of pools) {
      for (const sub of category.subcategories || []) {
        if ((sub.parent_id ?? null) !== null) continue;
        if (!isGenerationCode(sub.code)) continue;
        const name = normalize(sub.name);
        if (!name) continue;
        // Точний збіг назви (або назва з роками/уточненням у дужках) важливіший
        // за збіг за префіксом, тому серед кандидатів беремо найдовшу назву.
        let score = 0;
        if (name === wantedGeneration) score = 100;
        else if (wantedGeneration.startsWith(`${name} `)) score = 80;
        else if (name.startsWith(`${wantedGeneration} `)) score = 60;
        if (score === 0) continue;
        if (!best || score > best.score || (score === best.score && name.length > normalize(best.sub.name).length)) {
          best = { sub, score };
        }
      }
    }
    return best ? best.sub : null;
  }, [catalogTree, editingSchematic?.generation, editingSchematic?.model, formCategory]);

  /**
   * Товар належить гілці покоління? Беремо всі підкатегорії товару (основну й
   * додаткові зв'язки productsubcategorylink) і підіймаємось ланцюжком parent_id
   * до верхнього рівня: якщо там підкатегорія-покоління схеми - товар проходить.
   * Товар, чиї підкатегорії лежать в іншій гілці (Refresh у схемі Classic), не
   * проходить. Товар без жодної резолвної підкатегорії теж не проходить.
   */
  const productWithinGeneration = (product: Product, generationId: number) => {
    const ids = [
      ...(product.subcategory_ids || []),
      ...(product.subcategory_id ? [product.subcategory_id] : []),
    ];
    for (const id of ids) {
      let current = subcategoryIndex.get(id);
      let guard = 0;
      while (current && guard < 20) {
        if (current.parentId === generationId) return true;
        current = current.parentId != null ? subcategoryIndex.get(current.parentId) : undefined;
        guard += 1;
      }
    }
    return false;
  };

  /**
   * Місце вузла каталогу в схемі: модель, покоління, розділ, підсистема.
   * Джерело - прив'язка за id, тому перенесення вузла не розриває схему.
   */
    const schematicNodeIndex = useMemo(() => {
    const byId = new Map<
      number,
      {
        modelId: number;
        modelName: string;
        name: string;
        parentId: number | null;
        code: string;
      }
    >();
    for (const model of schematicTreeModels) {
      for (const node of model.nodes || []) {
        byId.set(node.id, {
          modelId: model.id,
          modelName: model.name,
          name: node.name,
          parentId: node.parent_id ?? null,
          code: node.code || '',
        });
      }
    }
    return byId;
  }, [schematicTreeModels]);

  /** Повний шлях вузла за id (усі рівні, хоч 5): модель › … › вузол. */
  const nodePathLabels = (nodeId: number | null): string[] | null => {
    if (!nodeId) return null;
    if (nodeId < 0) {
      const model = schematicTreeModels.find((m) => m.id === -nodeId);
      return model ? [model.name] : null;
    }
    const names: string[] = [];
    let current = schematicNodeIndex.get(nodeId);
    if (!current) return null;
    const modelName = current.modelName;
    const seen = new Set<number>();
    let cursor: number | null = nodeId;
    while (cursor != null && current && !seen.has(cursor)) {
      seen.add(cursor);
      names.unshift(current.code && current.parentId == null && isGenerationCode(current.code)
        ? `${current.name} ${current.code}`.replace(/\s+/g, ' ').trim()
        : current.name);
      cursor = current.parentId;
      current = cursor != null ? schematicNodeIndex.get(cursor) : undefined;
    }
    return [modelName, ...names];
  };

  /**
   * Місце вузла дерева схем: модель, покоління, розділ, підсистема.
   * Джерело - прив'язка за id, тому перенесення вузла не розриває схему.
   */
  const placementForSubcategory = (subcategoryId: number | null) => {
    if (!subcategoryId) return null;
    if (subcategoryId < 0) {
      const model = schematicTreeModels.find((m) => m.id === -subcategoryId);
      if (!model) return null;
      const option = modelOptions.find((item) => item.category_id === model.id);
      return {
        category: model.name,
        model: option?.model || model.name,
        generation: '',
        section: '',
        subsystem: '',
      };
    }
    const node = schematicNodeIndex.get(subcategoryId);
    if (!node) return null;
    type NodeEntry = {
      modelId: number;
      modelName: string;
      name: string;
      parentId: number | null;
      code: string;
    };
    const chain: NodeEntry[] = [];
    let current: NodeEntry | undefined = node;
    let guard = 0;
    while (current && guard < 20) {
      chain.push(current);
      current = current.parentId != null ? schematicNodeIndex.get(current.parentId) : undefined;
      guard += 1;
    }
    const isGeneration = (item: { parentId: number | null; code: string }) =>
      item.parentId == null && isGenerationCode(item.code);
    const generationNode = chain.find(isGeneration);
    const filtered = chain.filter((item) => !isGeneration(item));
    const section = filtered.length >= 2 ? filtered[1].name : filtered[0]?.name || '';
    const subsystem = filtered.length >= 2 ? filtered[0].name : '';
    const option = modelOptions.find((item) => item.category_id === node.modelId);
    return {
      category: node.modelName,
      model: option?.model || node.modelName,
      generation:
        generationNode?.name ||
        (option?.generation_nodes?.length ? '' : defaultGenerationFor(option)),
      section,
      subsystem,
    };
  };



  /** Фактичний шлях схеми за її вузлом дерева схем: модель / покоління / розділ. */
  const actualPathForSchematic = (s: SchematicSummary): string => {
    const nodeId = s.schematic_node_id ?? s.subcategory_id ?? null;
    if (nodeId != null && schematicNodeIndex.has(nodeId)) {
      const names: string[] = [];
      let cursorId: number | null = nodeId;
      const seen = new Set<number>();
      while (cursorId != null && !seen.has(cursorId)) {
        seen.add(cursorId);
        const entry = schematicNodeIndex.get(cursorId);
        if (!entry) break;
        names.unshift(entry.name);
        cursorId = entry.parentId;
      }
      const modelName = schematicNodeIndex.get(nodeId)?.modelName || '';
      return [modelName, ...names].filter(Boolean).join(' / ');
    }
    if (s.schematic_model_id != null) {
      const treeModel = schematicTreeModels.find((m) => m.id === s.schematic_model_id);
      if (treeModel) return treeModel.name;
    }
    return [s.model, s.generation, s.section, s.subsystem].filter(Boolean).join(' / ');
  };

  /** Покоління (корінь з кодом років) для вузла-цілі переміщення, якщо воно є. */
  const generationForNodeId = (
    nodeId: number
  ): { label: string; years: { start: number | null; end: number | null } } | null => {
    let cursorId: number | null = nodeId;
    const seen = new Set<number>();
    while (cursorId != null && !seen.has(cursorId)) {
      seen.add(cursorId);
      const entry = schematicNodeIndex.get(cursorId);
      if (!entry) break;
      if (entry.parentId == null && isGenerationCode(entry.code)) {
        return { label: entry.name, years: parseGenerationYears(entry.code) };
      }
      cursorId = entry.parentId;
    }
    return null;
  };

  /**
   * ЄДИНА derivation покоління для фільтра списку: підіймаємось ланцюгом
   * предків від вузла до кореня покоління (parentId == null і код покоління
   * за тим самим парсером isGenerationCode) і беремо його назву.
   * Предка-покоління немає (плоскі розділи Model X) -> порожній рядок
   * ОБОВ'ЯЗКОВО: будь-яке stale-покоління попереднього кліку давало
   * порожню панель. Використовувати в КОЖНІЙ гілці вибору вузла дерева.
   */
  const deriveGenerationForTreeNode = (nodeId: number | null | undefined): string => {
    if (nodeId == null) return '';
    let cursorId: number | null = nodeId;
    const seen = new Set<number>();
    while (cursorId != null && !seen.has(cursorId)) {
      seen.add(cursorId);
      const entry = schematicNodeIndex.get(cursorId);
      if (!entry) break;
      if (entry.parentId == null && isGenerationCode(entry.code)) return entry.name;
      cursorId = entry.parentId;
    }
    return '';
  };

  /**
   * Де товар лежить у каталозі: модель, розділ і підсистема.
   * Це і є «тягнеться з каталогу» — і для фільтра, і для розділу схеми.
   */
  const resolveProductPlacement = (product: Product) => {
    const ids = [
      ...(product.subcategory_ids || []),
      ...(product.subcategory_id ? [product.subcategory_id] : []),
    ];
    for (const id of ids) {
      const entry = subcategoryIndex.get(id);
      if (!entry) continue;
      const parent = entry.parentId ? subcategoryIndex.get(entry.parentId) : null;
      return {
        categoryName: entry.categoryName,
        section: parent ? parent.name : entry.name,
        subsystem: parent ? entry.name : '',
        subcategoryName: entry.name,
      };
    }
    return null;
  };


  // Розділи/підсистеми з каталогу для обраної моделі
  const [sectionOptions, setSectionOptions] = useState<SchematicSectionOption[]>([]);
  // Окремо від списку: пустий список після завершеної загрузки - не «завантаження».
  const [sectionOptionsLoading, setSectionOptionsLoading] = useState(false);
  const [sectionMode, setSectionMode] = useState<'catalog' | 'custom'>('catalog');
  const [subsystemMode, setSubsystemMode] = useState<'catalog' | 'custom'>('catalog');

  // Чернетка: знімок схеми на момент відкриття + пропозиція відновити
  const loadedSnapshot = useRef<string>('');
  // Підказка про якість завантаженої картинки (від неї залежить різкість при наближенні)
  const [imageQualityHint, setImageQualityHint] = useState<string | null>(null);
  // Завантаження креслення за посиланням (напр. з EPC Tesla)
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [uploadingByUrl, setUploadingByUrl] = useState(false);
  const [draftToRestore, setDraftToRestore] = useState<{ savedAt: string; schematic: Schematic } | null>(null);

  // Catalog products for linking
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState<string>('');

  /**
   * Скільки товарів каталогу реально лежить у гілці покоління схеми.
   * У моделях, де каталог ще не розкладено за поколіннями (Model X: розділи
   * лежать на верхньому рівні, а тека «Classic» порожня), строге фільтрування
   * за поколінням віддало б 0 товарів. Тому фільтр вмикаємо лише тоді, коли
   * гілка справді наповнена, інакше лишається фільтр за моделлю.
   */
  const generationBranchProducts = useMemo(() => {
    if (!schematicGenerationNode) return 0;
    let count = 0;
    for (const product of catalogProducts) {
      if (productWithinGeneration(product, schematicGenerationNode.id)) count += 1;
    }
    return count;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogProducts, schematicGenerationNode, subcategoryIndex]);

  // Область «Вузол»: товари підкатегорії каталогу, до якої прив'язана схема
  // (разом із вкладеними). Порожня або без прив'язки - товари точок схем
  // цієї підсистеми, як раніше.
  const nodeProductIds = useMemo(() => {
    const bindingId = formSubcategoryId != null && formSubcategoryId > 0 ? formSubcategoryId : null;
    if (bindingId != null) {
      const insideBinding = (id: number) => {
        let current: number | null = id;
        let guard = 0;
        while (current != null && guard < 20) {
          if (current === bindingId) return true;
          current = subcategoryIndex.get(current)?.parentId ?? null;
          guard += 1;
        }
        return false;
      };
      const ids = catalogProducts
        .filter((product) =>
          [
            ...(product.subcategory_ids || []),
            ...(product.subcategory_id ? [product.subcategory_id] : []),
          ].some(insideBinding)
        )
        .map((product) => product.id);
      if (ids.length > 0) return ids;
    }
    return schemeProductIds;
  }, [formSubcategoryId, catalogProducts, subcategoryIndex, schemeProductIds]);

  /**
   * Підпис покоління для мітки над пікером: сама назва, коли фільтр працює,
   * або чесне пояснення, чому пікер звужено лише за моделлю.
   */
  const pickerGenerationLabel = useMemo(() => {
    const generationName = (editingSchematic?.generation || '').trim();
    if (!schematicGenerationNode) {
      return generationName
        ? `${generationName}: покоління не знайдене в каталозі`
        : 'покоління не визначене';
    }
    if (generationBranchProducts === 0) {
      return `${schematicGenerationNode.name}: у гілці немає товарів, фільтр за моделлю`;
    }
    return schematicGenerationNode.name;
  }, [schematicGenerationNode, generationBranchProducts, editingSchematic?.generation]);


  // Буфер обміну для точок: одна деталь може стояти у кількох місцях схеми,
  // тому точку можна скопіювати (⌘C) і вставити (⌘V).
  const [pointClipboard, setPointClipboard] = useState<SchematicHotspot | null>(null);
  // Щойно доданий/переставлений варіант підсвічуємо і прокручуємо до нього —
  // інакше здається, що «додав, а нічого не з'явилось»
  const variantsListRef = useRef<HTMLDivElement | null>(null);
  const [flashVariantIdx, setFlashVariantIdx] = useState<number | null>(null);
  // Номер точки на схемі: даємо очистити поле й вписати нове число
  // (раніше порожнє значення одразу перетворювалось на «1»)
  const [numberDraft, setNumberDraft] = useState<Record<number, string>>({});

  // Add/Link Variant Modal state
  const [isVariantModalOpen, setIsVariantModalOpen] = useState(false);
  const [variantModalTarget, setVariantModalTarget] = useState<'new' | { hotspotIdx: number; varIdx: number }>('new');
  const [variantModalStep, setVariantModalStep] = useState<'choice' | 'search'>('choice');
  const [productSearchQuery, setProductSearchQuery] = useState('');
  const [filterBySchematicModel, setFilterBySchematicModel] = useState(true);

  // Image canvas ref
  const imageContainerRef = useRef<HTMLDivElement>(null);
  // Натуральні розміри картинки редактора (для боксу при повороті на 90/270).
  // Прив'язані до URL, щоб розміри попередньої схеми не підхопились помилково.
  const [editorImageSize, setEditorImageSize] = useState<{ url: string; width: number; height: number } | null>(null);

  useEffect(() => {
    loadModelOptions();
    api.getCategoriesTree().then(setCatalogTree).catch(() => setCatalogTree([]));
    api.getSchematicTree().then(setSchematicTreeModels).catch(() => setSchematicTreeModels([]));
  }, []);

  // Після повторного входу (сесія протухла) підтягуємо дані заново —
  // щоб не лишались банери помилок від невдалих запитів
  useEffect(() => {
    const handleTokensRefreshed = () => {
      loadModelOptions();
      loadSchematics();
      api.getSchematicTree().then(setSchematicTreeModels).catch(() => {});
    };
    window.addEventListener('admin-tokens-refreshed', handleTokensRefreshed);
    return () => window.removeEventListener('admin-tokens-refreshed', handleTokensRefreshed);
  }, []);

  // Схеми показуємо лише коли шлях пройдено: модель → розділ → (підсистема).
  // Виняток — пошук: він шукає по всіх схемах.
  /**
   * Покоління моделі одним зведеним списком: бекендні опції плюс кореневі
   * вузли дерева, які підпадають під єдине правило коду покоління, але ще
   * не потрапили в бекендний список (напр. TEST з кодом '2025 - ...').
   * Сортування - за роками коду; відкритий кінець - далеке майбутнє (9999).
   */
  const generationYearsOf = (item: GenerationOptionItem) => {
    const fromCode = parseGenerationYears(item.code);
    if (fromCode.start !== null) return fromCode;
    if (item.year_start != null) return { start: item.year_start, end: OPEN_END_YEAR };
    return { start: null, end: null } as { start: number | null; end: number | null };
  };
  const mergedGenerationOptions = (option: SchematicModelOption): GenerationOptionItem[] => {
    // Ключ - id вузла покоління: два «Classic» в одній моделі - різні покоління.
    const byName = new Map<string, GenerationOptionItem>();
    const keyOf = (name: string) => name.trim().toLowerCase();
    const keyFor = (item: { name: string; node_id?: number | null; subcategory_id?: number | null }) => {
      const id = item.node_id ?? item.subcategory_id;
      return id != null ? `id:${id}` : keyOf(item.name);
    };
    const backendItems: GenerationOptionItem[] =
      option.generation_nodes && option.generation_nodes.length > 0
        ? option.generation_nodes
        : (option.generations || [])
            .filter((g) => g && g !== 'Всі покоління')
            .map((g) => ({
              name: g,
              label: g === 'Стандартна' ? 'Classic' : g,
              subcategory_id: null,
              year_start: null,
              count: 0,
            }));
    for (const item of backendItems) {
      if (item.name) byName.set(keyFor(item), item);
    }
    const treeModel =
      schematicTreeModels.find((m) => m.id === option.category_id) ||
      schematicTreeModels.find((m) => m.name === option.category);
    for (const node of treeModel?.nodes || []) {
      if (!isGenerationTreeNode(node)) continue;
      const k = `id:${node.id}`;
      if (byName.has(k) || byName.has(keyOf(node.name))) continue;
      const years = parseGenerationYears(node.code);
      const code = (node.code || '').trim();
      byName.set(k, {
        name: node.name,
        label: code ? `${node.name} ${code}` : node.name,
        code: node.code || '',
        subcategory_id: node.id,
        node_id: node.id,
        year_start: years.start,
        count: 0,
      });
    }
    return [...byName.values()].sort((a, b) => {
      const ya = generationYearsOf(a);
      const yb = generationYearsOf(b);
      if (ya.start === null && yb.start === null) return 0;
      if (ya.start === null) return 1;
      if (yb.start === null) return -1;
      if (ya.start !== yb.start) return ya.start - yb.start;
      return (ya.end ?? OPEN_END_YEAR) - (yb.end ?? OPEN_END_YEAR);
    });
  };
  /** У категорії немає поколінь (немає підкатегорій з роками) - схема одразу в розділах. */
  const categoryHasGenerations = (option?: SchematicModelOption | null): boolean =>
    !!option && (option.pinned_generation || mergedGenerationOptions(option).length > 0);
  /** Покоління за замовчуванням для категорії: без поколінь - порожнє, не «Classic». */
  const defaultGenerationFor = (option?: SchematicModelOption | null): string =>
    option && categoryHasGenerations(option) ? option.generation || '' : '';

  // Підпис моделі в списку: справжні покоління (вузли з роками), а якщо їх
  // немає - кількість розділів.
  const modelStructureLabel = (option: SchematicModelOption): string => {
    const generations = mergedGenerationOptions(option).filter(
      (item) => item.subcategory_id != null || item.node_id != null
    );
    if (generations.length > 0) {
      return pluralWord(generations.length, 'покоління', 'покоління', 'поколінь');
    }
    const treeModel =
      schematicTreeModels.find((m) => m.id === option.category_id) ||
      schematicTreeModels.find((m) => m.name === option.category);
    const sections = (treeModel?.nodes || []).filter((n) => !n.parent_id).length;
    return pluralWord(sections, 'розділ', 'розділи', 'розділів');
  };

  const activeFilterOption = modelOptions.find((o) => o.category === filterModel) || null;
  const filterGenerationOptions = activeFilterOption
    ? mergedGenerationOptions(activeFilterOption)
    : [];
  const needsGeneration = filterGenerationOptions.length > 1;
  const sectionStepNumber = 1;
  const subsystemStepNumber = 2;
  const showModelLanding =
    filterModel === ALL_MODELS_KEY && !searchQuery.trim() && modelOptions.length > 0;
  // Рядки лендингу лишаються видимими і з розкритою моделлю (інлайн-аккордеон).
  const showModelsLandingRows =
    !searchQuery.trim() &&
    modelOptions.length > 0 &&
    (filterModel === ALL_MODELS_KEY ||
      expandedModelName !== null ||
      selectedLandingModelName !== null);

  // --- Дерево підкатегорій обраної моделі для EPC-панелі керування ---
  const activeSchematicModel =
    schematicTreeModels.find((m) => m.id === activeFilterOption?.category_id) ||
    schematicTreeModels.find((m) => m.name === filterModel) ||
    null;
  const treeByParent = useMemo(() => {
    const map = new Map<number | null, SchematicTreeNode[]>();
    for (const sub of activeSchematicModel?.nodes || []) {
      const key = sub.parent_id ?? null;
      const bucket = map.get(key) || [];
      bucket.push(sub);
      map.set(key, bucket);
    }
    return map;
  }, [activeSchematicModel]);

  // Ефективний стан згортання саме активної моделі; для інших моделей і на
  // свіжому вході - null, тобто повністю закрите дерево (лише кореневі вузли).
  const collapsedNodeIds =
    collapsedByModel.modelId === activeSchematicModel?.id ? collapsedByModel.ids : null;

  // Піддерево обраного вузла дерева (він сам + усі нащадки за id).
  // Панель списку показує схеми ПІДДЕРЕВА, а не лише прямі схеми вузла:
  // у коренів поколінь прямих схем немає, а живі схеми лежать нижче.
  const selectedSubtreeNodeIds = useMemo(() => {
    if (selectedTreeNodeId == null) return null;
    const ids = new Set<number>();
    const stack: number[] = [selectedTreeNodeId];
    while (stack.length > 0) {
      const id = stack.pop() as number;
      if (ids.has(id)) continue;
      ids.add(id);
      for (const child of treeByParent.get(id) || []) stack.push(child.id);
    }
    return ids;
  }, [selectedTreeNodeId, treeByParent]);

  // Стан згортання гілок НЕ відновлюємо зі storage: свіжий вхід на сторінку і
  // вхід у дерево будь-якої моделі завжди показують усі вузли закритими
  // (collapsedNodeIds=null вище). Розкриття - лише кліком по шеврону вузла.
  const setNodeCollapsed = (nodeId: number, collapsed: boolean) => {
    const model = activeSchematicModel;
    if (!model) return;
    const nodes = model.nodes || [];
    const withChildren = new Set(
      nodes.map((n) => n.parent_id).filter((p): p is number => p != null)
    );
    const base =
      collapsedNodeIds ?? nodes.filter((n) => withChildren.has(n.id)).map((n) => n.id);
    let next: number[];
    if (collapsed) {
      // Згортання батька скидає розкриття всіх його нащадків: повторне
      // відкриття батька показує дітей закритими на всіх рівнях.
      const childrenByParent = new Map<number, number[]>();
      for (const n of nodes) {
        if (n.parent_id != null) {
          const bucket = childrenByParent.get(n.parent_id) || [];
          bucket.push(n.id);
          childrenByParent.set(n.parent_id, bucket);
        }
      }
      const toCollapse = new Set<number>([nodeId]);
      const stack = [nodeId];
      while (stack.length > 0) {
        const currentId = stack.pop() as number;
        for (const childId of childrenByParent.get(currentId) || []) {
          toCollapse.add(childId);
          stack.push(childId);
        }
      }
      next = Array.from(
        new Set([...base, ...Array.from(toCollapse).filter((id) => withChildren.has(id))])
      );
    } else {
      next = base.filter((id) => id !== nodeId);
    }
    setCollapsedByModel({ modelId: model.id, ids: next });
  };

  const refreshCategoryTreeData = async (refreshModelOptions: boolean) => {
    try {
      setSchematicTreeModels(await api.getSchematicTree());
    } catch {
      // Лишаємо попереднє дерево: помилку покаже наступна дія власника.
    }
    if (refreshModelOptions) {
      loadModelOptions();
    }
    const categoryId = activeSchematicModel?.id;
    if (categoryId && filterModel !== ALL_MODELS_KEY) {
      try {
        const sections = await api.getSchematicSectionOptions(
          categoryId,
          needsGeneration && filterGeneration ? filterGeneration : undefined
        );
        setFilterSections(sections);
      } catch {
        // Розділи підтягне ефект фільтра.
      }
    }
  };

  const openModelEditor = (model: SchematicTreeModel) => {
    setEditingModel(model);
    setModelFormName(model.name);
    setModelFormPhoto(null);
    setModelFormPreview(null);
    setModelFormError(null);
  };

  const openModelEditorByName = (name: string) => {
    const model = schematicTreeModels.find((m) => m.name === name);
    if (model) {
      openModelEditor(model);
      return;
    }
    const opt = modelOptions.find((o) => o.category === name);
    if (opt?.category_id != null) {
      openModelEditor({ id: opt.category_id, name: opt.category, image: opt.image, nodes: [] });
    }
  };

  /**
   * Рядок лендингу відкриває модель і її дерево схем (як клік по картці раніше).
   * Покоління тепер не обирають пилюлями над панеллю: для моделі з кількома
   * поколіннями одразу беремо покоління за замовчуванням опції, а інше
   * покоління - кліком по його кореневому вузлу в панелі дерева.
   */
  // Спільний вибір моделі з лендингу (фільтри + панель вмісту). Розкриттям
  // акордеона тут не керуємо: його вмикає лише шеврон рядка.
  const applyLandingModelSelection = (option: SchematicModelOption) => {
    const generationNames = mergedGenerationOptions(option).map((node) => node.name);
    const defaultGeneration =
      generationNames.length > 1
        ? generationNames.includes(option.generation)
          ? option.generation
          : generationNames[0]
        : '';
    setFilterModel(option.category);
    setFilterGeneration(defaultGeneration);
    setFilterSection('');
    setFilterSubsystem('');
    // Модель обрано, але вузол дерева ще не обрано - жоден рядок
    // не отримує червону підсвітку вибору.
    setSelectedTreeNodeId(null);
    setShowCategoryTree(true);
  };

  // Клік по назві/рядку моделі: лише вибір (панель вмісту), БЕЗ розкриття.
  // Шеврон при цьому не повернутий, вкладені покоління/розділи сховані.
  const selectModelFromLanding = (option: SchematicModelOption) => {
    applyLandingModelSelection(option);
    setSelectedLandingModelName(option.category);
  };

  // Клік по шеврону рядка моделі: toggle розкриття акордеона + вибір.
  const openModelFromLanding = (option: SchematicModelOption) => {
    // Повторний клік по шеврону розкритої моделі згортає її (список лишається видимим).
    if (expandedModelName === option.category) {
      setExpandedModelName(null);
      setSelectedLandingModelName(null);
      // Згортання моделі скидає розкриття всього її дерева: повторне
      // розкриття шевроном показує покоління і розділи закритими.
      setCollapsedByModel({ modelId: option.category_id, ids: null });
      setFilterModel(ALL_MODELS_KEY);
      setFilterGeneration('');
      setFilterSection('');
      setFilterSubsystem('');
      setSelectedTreeNodeId(null);
      setShowCategoryTree(false);
      return;
    }
    applyLandingModelSelection(option);
    setExpandedModelName(option.category);
    setSelectedLandingModelName(null);
  };

  /**
   * Кнопка шапки рядка моделі: створити розділ верхнього рівня саме цієї моделі.
   * Той самий сценарій, що раніше у кнопці внизу піддерева (creatingUnder === null),
   * але якщо модель згорнута - спочатку розкриваємо її, щоб форма була видима.
   */
  const handleCreateTopLevelSection = (option: SchematicModelOption) => {
    const isExpanded = expandedModelName === option.category;
    if (!isExpanded) {
      openModelFromLanding(option);
      setCreatingUnder(null);
    } else {
      setCreatingUnder(creatingUnder === null ? undefined : null);
    }
    setNewSubName('');
    setNewSubCode('');
  };

  /** Зберігає порядок моделей лендингу; бекенд сортує за sort_order спаданням. */
  const persistModelOrder = async (ordered: SchematicModelOption[]) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const previous = modelOptions;
    setModelOptions(ordered);
    try {
      await api.reorderSchematicModels(
        ordered.map((option, index) => ({
          id: option.category_id,
          sort_order: (ordered.length - index) * 10,
        }))
      );
      await refreshCategoryTreeData(true);
    } catch (orderError) {
      setModelOptions(previous);
      const msg = orderError instanceof Error ? orderError.message : '';
      setError(msg || 'Не вдалося зберегти порядок моделей');
    }
  };

  const moveModelInLanding = (option: SchematicModelOption, dir: -1 | 1) => {
    const idx = modelOptions.findIndex((o) => o.category_id === option.category_id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= modelOptions.length) return;
    const ordered = [...modelOptions];
    [ordered[idx], ordered[target]] = [ordered[target], ordered[idx]];
    void persistModelOrder(ordered);
  };

  const handleDropModelOnLanding = (target: SchematicModelOption) => {
    const sourceId = dragModelId ?? target.category_id;
    setDragModelId(null);
    setDragModelOverId(null);
    if (sourceId === target.category_id) return;
    const from = modelOptions.findIndex((o) => o.category_id === sourceId);
    const to = modelOptions.findIndex((o) => o.category_id === target.category_id);
    if (from < 0 || to < 0) return;
    const ordered = [...modelOptions];
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    void persistModelOrder(ordered);
  };

  /**
   * Корзина рядка лендингу. З бекенду семантику не міняємо: видаляємо лише
   * порожню модель (без вузлів і схем), непусту блокуємо тут, щоб випадково
   * не знести дерево моделі з лендингу.
   */
  const handleDeleteLandingModel = async (option: SchematicModelOption) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const treeModel = schematicTreeModels.find((m) => m.id === option.category_id);
    const hasNodes =
      (treeModel?.nodes?.length || 0) > 0 || (option.generations?.length || 0) > 0;
    const hasSchemes = (option.schematics_count || 0) > 0;
    if (hasNodes || hasSchemes) {
      setError(
        `Модель «${option.category}» не можна видалити: у неї є вузли або схеми. Спочатку видаліть їх у дереві моделі.`
      );
      return;
    }
    if (!window.confirm(`Видалити модель «${option.category}»?`)) return;
    setModelRowBusyId(option.category_id);
    try {
      await api.deleteSchematicModel(option.category_id);
      if (
        expandedModelName === option.category ||
        selectedLandingModelName === option.category
      ) {
        setExpandedModelName(null);
        setSelectedLandingModelName(null);
        setFilterModel(ALL_MODELS_KEY);
        setFilterGeneration('');
        setFilterSection('');
        setFilterSubsystem('');
        setShowCategoryTree(false);
      }
      setSuccessMsg(`Модель «${option.category}» видалено`);
      window.setTimeout(() => setSuccessMsg(null), 2500);
      await refreshCategoryTreeData(true);
    } catch (deleteError) {
      const msg = deleteError instanceof Error ? deleteError.message : '';
      setError(msg || 'Не вдалося видалити модель');
    } finally {
      setModelRowBusyId(null);
    }
  };

  const handleSaveModelEditor = async () => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (!editingModel || modelSaving) return;
    const name = modelFormName.trim();
    if (!name) {
      setModelFormError('Вкажіть назву моделі');
      return;
    }
    setModelSaving(true);
    setModelFormError(null);
    try {
      const updated = await api.updateSchematicModel(editingModel.id, {
        name,
        file: modelFormPhoto || undefined,
      });
      if (modelFormPhoto && !updated?.image) {
        setModelFormError(
          'Не вдалося завантажити фото моделі: сервер не повернув зображення. Спробуйте інший файл.'
        );
        return;
      }
      const oldName = editingModel.name;
      setEditingModel(null);
      setSuccessMsg(`Модель «${name}» збережено`);
      if (filterModel === oldName) setFilterModel(name);
      if (expandedModelName === oldName) setExpandedModelName(name);
      if (selectedLandingModelName === oldName) setSelectedLandingModelName(name);
      await refreshCategoryTreeData(true);
    } catch (saveError) {
      const msg = saveError instanceof Error ? saveError.message : '';
      setModelFormError(msg ? `Не вдалося зберегти модель: ${msg}` : 'Не вдалося зберегти модель');
    } finally {
      setModelSaving(false);
    }
  };

  const openNodeEditor = (node: SchematicTreeNode) => {
    setEditingNode(node);
    setNodeFormName(node.name);
    setNodeFormCode(node.code || '');
    setNodeFormPhoto(null);
    setNodeFormPlacement(resolvePhotoPlacement(node.photo_placement));
    setNodeFormPreview(null);
    setNodeFormError(null);
  };

  const handleSaveNodeEditor = async () => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (!editingNode || nodeSaving) return;
    const name = nodeFormName.trim();
    if (!name) {
      setNodeFormError('Вкажіть назву розділу');
      return;
    }
    setNodeSaving(true);
    setNodeFormError(null);
    try {
      const updated = await api.updateSchematicNode(
        editingNode.id,
        name,
        nodeFormCode.trim() || undefined,
        editingNode.parent_id ?? undefined,
        nodeFormPhoto || undefined,
        editingNode.sort_order,
        nodeFormPlacement
      );
      if (nodeFormPhoto && !updated?.image) {
        setNodeFormError(
          'Не вдалося завантажити фото вузла: сервер не повернув зображення. Спробуйте інший файл.'
        );
        return;
      }
      setEditingNode(null);
      setSuccessMsg(`Розділ «${name}» збережено`);
      await refreshCategoryTreeData(editingNode.parent_id == null);
    } catch (saveError) {
      const msg = saveError instanceof Error ? saveError.message : '';
      setNodeFormError(
        nodeFormPhoto && msg
          ? `Не вдалося завантажити фото вузла: ${msg}`
          : msg
            ? `Не вдалося зберегти розділ: ${msg}`
            : 'Не вдалося зберегти розділ'
      );
    } finally {
      setNodeSaving(false);
    }
  };

  /**
   * Цілі для переміщення розділу: верхній рівень моделі (-1) і всі вузли
   * цієї моделі, КРІМ самого розділу та його нащадків (їхній батьківський
   * шлях замикався б на себе). Підпис - повний шлях від моделі з кодом
   * вузла в дужках, як у пікерах переміщення схем і категорій.
   */
  type ReparentOption = { id: number; label: string; depth: number; isCurrent: boolean };
  // Джерело і ціль пікера переміщення розділу: модель вузла беремо з
  // індексу дерев схем (він знає модель кожного вузла), а ціль - зі
  // стану пікера (за замовчуванням та сама модель, що й у вузла).
  const reparentSourceModelId = reparentNode
    ? (schematicNodeIndex.get(reparentNode.id)?.modelId ??
      reparentNode.model_id ??
      activeSchematicModel?.id ??
      null)
    : null;
  const reparentSourceModel = reparentSourceModelId != null
    ? schematicTreeModels.find((m) => m.id === reparentSourceModelId) || null
    : null;
  const reparentIsGenerationNode = reparentNode ? isGenerationTreeNode(reparentNode) : false;
  const reparentPickerModels: SchematicTreeModel[] = reparentIsGenerationNode
    ? [reparentSourceModel || activeSchematicModel].filter(
        (m): m is SchematicTreeModel => m != null
      )
    : schematicTreeModels.length > 0
      ? schematicTreeModels
      : [activeSchematicModel].filter((m): m is SchematicTreeModel => m != null);
  const reparentTargetModel =
    (reparentTargetModelId != null
      ? schematicTreeModels.find((m) => m.id === reparentTargetModelId)
      : undefined) ||
    reparentSourceModel ||
    activeSchematicModel ||
    null;
  const reparentIsCrossModel =
    reparentNode != null &&
    reparentTargetModel != null &&
    reparentSourceModelId != null &&
    reparentTargetModel.id !== reparentSourceModelId;
  // Скільки прив'язаних схем у піддереві розділу - рахуємо лише за вже
  // завантаженими списками (поточний список схем + попередження).
  const reparentSubtreeSchematicCount = useMemo(() => {
    if (!reparentNode) return 0;
    const sourceNodes = reparentSourceModel?.nodes || activeSchematicModel?.nodes || [];
    const subtree = new Set<number>([reparentNode.id]);
    const stack = [reparentNode.id];
    while (stack.length > 0) {
      const currentId = stack.pop() as number;
      for (const node of sourceNodes) {
        if (node.parent_id === currentId && !subtree.has(node.id)) {
          subtree.add(node.id);
          stack.push(node.id);
        }
      }
    }
    const seen = new Set<number>();
    let count = 0;
    for (const item of [...schematics, ...orphanSchematics]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (item.schematic_node_id != null && subtree.has(item.schematic_node_id)) count += 1;
    }
    return count;
  }, [reparentNode, reparentSourceModel, activeSchematicModel, schematics, orphanSchematics]);
  const reparentOptions: ReparentOption[] = useMemo(() => {
    if (!reparentNode || !reparentTargetModel) return [];
    const model = reparentTargetModel;
    const nodes = model.nodes || [];
    // Виключаємо сам розділ і його нащадків з дерева джерела: якщо цільова
    // модель та сама, вони фізично є в цільовому дереві; при кросс-модельному
    // переносі їх у цільовому дереві немає, тож набір просто не спрацює.
    const sourceNodes = reparentSourceModel?.nodes || [];
    const excluded = new Set<number>([reparentNode.id]);
    const stack = [reparentNode.id];
    while (stack.length > 0) {
      const currentId = stack.pop() as number;
      for (const node of sourceNodes) {
        if (node.parent_id === currentId && !excluded.has(node.id)) {
          excluded.add(node.id);
          stack.push(node.id);
        }
      }
    }
    const currentParentId = reparentNode.parent_id ?? -1;
    const isGenerationNode = isGenerationTreeNode(reparentNode);
    const out: ReparentOption[] = [
      {
        id: -1,
        label: `Верхній рівень «${model.name}»`,
        depth: 0,
        isCurrent:
          !reparentIsCrossModel && currentParentId === -1,
      },
    ];
    // Для покоління переміщення вниз не існує: бекенд відхилить генерацію
    // під будь-якого батька, тож фронт не веде адміністратора в тупик.
    if (isGenerationNode) return out;
    const byParent = new Map<number | null, SchematicTreeNode[]>();
    for (const node of nodes) {
      const bucket = byParent.get(node.parent_id ?? null) || [];
      bucket.push(node);
      byParent.set(node.parent_id ?? null, bucket);
    }
    const walk = (parentId: number | null, segments: string[], depth: number) => {
      for (const node of byParent.get(parentId) || []) {
        if (excluded.has(node.id)) continue;
        const segment = node.code ? `${node.name} (${node.code})` : node.name;
        const next = [...segments, segment];
        out.push({
          id: node.id,
          label: next.join(' › '),
          depth,
          isCurrent: !reparentIsCrossModel && currentParentId === node.id,
        });
        walk(node.id, next, depth + 1);
      }
    };
    walk(null, [model.name], 1);
    return out;
    // reparentIsCrossModel похідний від reparentNode/reparentTargetModel вище.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reparentNode, reparentTargetModel, reparentSourceModel, reparentIsCrossModel]);

  const openReparentPicker = (node: SchematicTreeNode) => {
    setReparentNode(node);
    setReparentQuery('');
    // Цільова модель за замовчуванням - модель самого вузла; далі власник
    // може перемкнути її перемикачем угорі модалки (кросс-модельний перенос).
    const sourceModelId =
      schematicNodeIndex.get(node.id)?.modelId ?? node.model_id ?? activeSchematicModel?.id ?? null;
    setReparentTargetModelId(sourceModelId);
    setReparentCrossAck(false);
    // До вибору підсвічуємо поточного батька, щоб відмова від змін була чесною.
    setReparentSelectedParentId(node.parent_id ?? -1);
    setReparentError(null);
    clearReparentHighlight();
  };

  const handleReparentTargetModelChange = (modelId: number) => {
    setReparentTargetModelId(modelId);
    // Нова модель - нові цілі: скидаємо вибір на верхній рівень цієї моделі.
    setReparentSelectedParentId(-1);
    setReparentCrossAck(false);
    setReparentError(null);
  };

  const expandReparentChain = (targetParentId: number, model?: SchematicTreeModel | null) => {
    const targetModel = model || activeSchematicModel;
    const nodes = targetModel?.nodes || [];
    const byId = new Map<number, SchematicTreeNode>(nodes.map((n) => [n.id, n]));
    const chain: number[] = [];
    let current: SchematicTreeNode | undefined = byId.get(targetParentId);
    while (current) {
      chain.push(current.id);
      current = current.parent_id != null ? byId.get(current.parent_id) : undefined;
    }
    if (chain.length === 0) return;
    const withChildren = new Set(
      nodes.map((n) => n.parent_id).filter((p): p is number => p != null)
    );
    // Виняток до правила «все закрито на вході»: явний reveal ланцюга
    // щойно переміщеного вузла. Базовий стан - повністю закрите дерево;
    // для тієї самої моделі беремо її поточний стан з пам'яті (не зі storage).
    const sameModelState =
      targetModel && collapsedByModel.modelId === targetModel.id ? collapsedByModel.ids : null;
    const base =
      (!model ? sameModelState : null) ??
      nodes.filter((n) => withChildren.has(n.id)).map((n) => n.id);
    const next = base.filter((id) => !chain.includes(id));
    if (targetModel) {
      setCollapsedByModel({ modelId: targetModel.id, ids: next });
    }
  };

  const handleConfirmReparent = async () => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (!reparentNode || reparentBusy || reparentSelectedParentId == null) return;
    const currentParentId = reparentNode.parent_id ?? -1;
    // Без змін лише у своїй моделі: кросс-модельний вибір «верхній рівень»
    // (-1) - це реальне переміщення в іншу модель, а не no-op.
    if (!reparentIsCrossModel && reparentSelectedParentId === currentParentId) {
      setReparentNode(null);
      return;
    }
    if (reparentIsCrossModel && !reparentCrossAck) return;
    const target = reparentOptions.find((o) => o.id === reparentSelectedParentId);
    const targetModel = reparentTargetModel;
    const sourceModelName = reparentSourceModel?.name || activeSchematicModel?.name || '';
    const targetModelName = targetModel?.name || '';
    setReparentBusy(true);
    setReparentError(null);
    try {
      // Звичайні поля вузла йдуть БЕЗ змін (той самий патерн, що й у
      // перейменуванні розділу): назва і код - поточні, файл не передається
      // (фото вузла сервер не скидає без нового файлу), photo_placement -
      // поточне значення. Змінюється тільки parent_id; -1 - верхній рівень
      // вибраної моделі. target_model_id - заморожений контракт бекенду:
      // id моделі, в яку розділ має переїхати.
      await api.updateSchematicNode(
        reparentNode.id,
        reparentNode.name,
        reparentNode.code || undefined,
        reparentSelectedParentId,
        undefined,
        reparentNode.sort_order,
        reparentNode.photo_placement || undefined,
        targetModel?.id
      );
      const movedId = reparentNode.id;
      const movedName = reparentNode.name;
      const targetParentId = reparentSelectedParentId;
      const wasCrossModel = reparentIsCrossModel;
      setReparentNode(null);
      setReparentCrossAck(false);
      setSuccessMsg(
        wasCrossModel && sourceModelName && targetModelName
          ? `Розділ «${movedName}» переміщено з моделі «${sourceModelName}» у модель «${targetModelName}»: ${
              target?.label || ''
            }`
          : target
            ? `Розділ «${movedName}» переміщено: ${target.label}`
            : `Розділ «${movedName}» переміщено`
      );
      scheduleReparentHighlight(movedId);
      await refreshCategoryTreeData(true);
      if (wasCrossModel && targetModel) {
        // Дерево цілі стає видимим: розкриваємо цільову модель, скидаємо
        // глибші фільтри і чесно обираємо переміщений розділ у новому домі.
        setExpandedModelName(targetModel.name);
        setFilterModel(targetModel.name);
        // Покоління нового дому: ланцюг предків цільового батька (він у
        // індексі вже старий, але його власні предки переїздом не мінялись).
        setFilterGeneration(
          targetParentId > 0 ? deriveGenerationForTreeNode(targetParentId) : ''
        );
        setFilterSection('');
        setFilterSubsystem('');
        setShowCategoryTree(true);
        setSelectedTreeNodeId(movedId);
        if (targetParentId > 0) expandReparentChain(targetParentId, targetModel);
      } else {
        // Той самий дім: якщо переміщений вузол був обраний у списку,
        // покоління фільтра перераховуємо з нового батька.
        if (selectedTreeNodeId === movedId) {
          setFilterGeneration(
            targetParentId > 0 ? deriveGenerationForTreeNode(targetParentId) : ''
          );
        }
        if (targetParentId > 0) expandReparentChain(targetParentId);
      }
    } catch (saveError) {
      const msg = saveError instanceof Error ? saveError.message : '';
      setReparentError(msg || 'Не вдалося перемістити розділ');
    } finally {
      setReparentBusy(false);
    }
  };

  const handleModelPhoto = async (file: File | undefined) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (!file || !activeSchematicModel || treeBusyId !== null) return;
    setTreeBusyId(activeSchematicModel.id);
    try {
      const updated = await api.updateSchematicModel(activeSchematicModel.id, {
        name: activeSchematicModel.name,
        file,
      });
      if (!updated?.image) {
        setError(
          'Не вдалося завантажити фото моделі: сервер не повернув зображення. Спробуйте інший файл.'
        );
        return;
      }
      setSuccessMsg(`Фото моделі «${activeSchematicModel.name}» оновлено`);
      await refreshCategoryTreeData(true);
    } catch (photoError) {
      const msg = photoError instanceof Error ? photoError.message : '';
      setError(
        msg
          ? `Не вдалося завантажити фото моделі: ${msg}`
          : 'Не вдалося завантажити фото моделі'
      );
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleCreateSchematicModel = async () => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const name = newModelName.trim();
    if (!name || treeBusyId !== null) return;
    setTreeBusyId(-1);
    try {
      await api.createSchematicModel(name, newModelPhoto);
      setNewModelName('');
      setNewModelPhoto(null);
      setShowModelForm(false);
      setSuccessMsg(`Модель схем «${name}» створено`);
      await refreshCategoryTreeData(true);
      setExpandedModelName(name);
      setFilterModel(name);
      setFilterGeneration('');
      setFilterSection('');
      setFilterSubsystem('');
      setShowCategoryTree(true);
    } catch (createError) {
      const msg = createError instanceof Error ? createError.message : '';
      setError(
        msg
          ? `Не вдалося створити модель схем: ${msg}`
          : 'Не вдалося створити модель схем. Можливо, така назва вже є.'
      );
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleCreateTreeSubcategory = async (parentId: number | null) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const name = newSubName.trim();
    if (!name || !activeSchematicModel || treeBusyId !== null) return;
    setTreeBusyId(-1);
    try {
      await api.createSchematicNode(
        activeSchematicModel.id,
        name,
        newSubCode.trim() || undefined,
        parentId ?? undefined
      );
      setNewSubName('');
      setNewSubCode('');
      setCreatingUnder(undefined);
      setSuccessMsg(`Розділ «${name}» створено`);
      await refreshCategoryTreeData(parentId === null);
    } catch {
      setError('Не вдалося створити розділ');
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleRenameTreeSubcategory = async (node: SchematicTreeNode) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const name = editingSubName.trim();
    if (!name || name === node.name || treeBusyId !== null) {
      setEditingSubId(null);
      return;
    }
    setTreeBusyId(node.id);
    try {
      // code передаємо далі обовʼязково: без нього бекенд затирає code,
      // а в поколінь там роки - вузол перестане бути поколінням в EPC.
      await api.updateSchematicNode(
        node.id,
        name,
        node.code || undefined,
        node.parent_id ?? undefined,
        undefined,
        node.sort_order
      );
      setEditingSubId(null);
      setSuccessMsg(`Розділ перейменовано на «${name}»`);
      await refreshCategoryTreeData(!node.parent_id);
    } catch {
      setError('Не вдалося перейменувати розділ');
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleMoveTreeSubcategory = async (node: SchematicTreeNode, direction: -1 | 1) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const siblings = [...(treeByParent.get(node.parent_id ?? null) || [])];
    const index = siblings.findIndex((s) => s.id === node.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= siblings.length || treeBusyId !== null) return;
    const tmp = siblings[index];
    siblings[index] = siblings[target];
    siblings[target] = tmp;
    setTreeBusyId(node.id);
    try {
      await api.reorderSchematicNodes(
        siblings.map((s, i) => ({ id: s.id, sort_order: (siblings.length - i) * 10 }))
      );
      await refreshCategoryTreeData(false);
    } catch {
      setError('Не вдалося змінити порядок розділів');
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleTreeSubcategoryPhoto = async (node: SchematicTreeNode, file: File | undefined) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (!file || treeBusyId !== null) return;
    setTreeBusyId(node.id);
    try {
      const updated = await api.updateSchematicNode(
        node.id,
        node.name,
        node.code || undefined,
        node.parent_id ?? undefined,
        file,
        node.sort_order
      );
      if (!updated?.image) {
        setError(
          'Не вдалося завантажити фото вузла: сервер не повернув зображення. Спробуйте інший файл.'
        );
        return;
      }
      setSuccessMsg(`Фото розділу «${node.name}» оновлено`);
      await refreshCategoryTreeData(false);
    } catch (photoError) {
      const photoMsg = photoError instanceof Error ? photoError.message : '';
      setError(
        photoMsg
          ? `Не вдалося завантажити фото вузла: ${photoMsg}`
          : 'Не вдалося завантажити фото вузла'
      );
    } finally {
      setTreeBusyId(null);
    }
  };

  const handleDeleteTreeSubcategory = async (node: SchematicTreeNode) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    if (treeBusyId !== null) return;
    const subtreeIds = new Set<number>();
    const collectSubtree = (id: number) => {
      if (subtreeIds.has(id)) return;
      subtreeIds.add(id);
      (treeByParent.get(id) || []).forEach((child) => collectSubtree(child.id));
    };
    collectSubtree(node.id);
    const linkedSchemeIds = new Set<number>();
    [...schematics, ...orphanSchematics].forEach((s) => {
      const nid = s.schematic_node_id ?? s.subcategory_id ?? null;
      if (nid != null && subtreeIds.has(nid)) linkedSchemeIds.add(s.id);
    });
    const linkedNote =
      linkedSchemeIds.size > 0
        ? ` Пов'язаних схем: ${linkedSchemeIds.size}. Пов'язані схеми буде відв'язано: вони зникнуть з вітрини поколінь і залишаться лише в попередженнях та пошуку, доки не переприв'язати.`
        : ` Пов'язані схеми буде відв'язано: вони зникнуть з вітрини поколінь і залишаться лише в попередженнях та пошуку, доки не переприв'язати.`;
    if (
      !confirm(
        `Видалити розділ «${node.name}» разом із вкладеними розділами?${linkedNote}`
      )
    ) {
      return;
    }
    setTreeBusyId(node.id);
    try {
      await api.deleteSchematicNode(node.id);
      setSuccessMsg(`Розділ «${node.name}» видалено`);
      await refreshCategoryTreeData(!node.parent_id);
    } catch (deleteError) {
      const deleteMsg = deleteError instanceof Error ? deleteError.message : '';
      setError(deleteMsg ? `Не вдалося видалити розділ: ${deleteMsg}` : 'Не вдалося видалити розділ');
    } finally {
      setTreeBusyId(null);
    }
  };

  const renderTreeCreateRow = (parentId: number | null, depth: number) => TREE_FROM_CATALOG ? null : (
    <div style={{ paddingLeft: depth * 24 }}>
      <div className="flex items-center gap-2 py-1.5 pr-2 flex-wrap">
        <input
          autoFocus
          value={newSubName}
          onChange={(e) => setNewSubName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleCreateTreeSubcategory(parentId);
            if (e.key === 'Escape') setCreatingUnder(undefined);
          }}
          placeholder="Назва нового розділу"
          className="flex-1 min-w-[180px] px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <input
          value={newSubCode}
          onChange={(e) => setNewSubCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleCreateTreeSubcategory(parentId);
            if (e.key === 'Escape') setCreatingUnder(undefined);
          }}
          placeholder="код (необовʼязково)"
          title="Код вузла. Для покоління - роки на початку, напр. 2027-2030 або 2025 - ..."
          className="w-[160px] px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      <button
        onClick={() => void handleCreateTreeSubcategory(parentId)}
        disabled={!newSubName.trim() || treeBusyId !== null}
        className="px-3 py-1.5 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
      >
        Створити
      </button>
        <button
          onClick={() => setCreatingUnder(undefined)}
          className="px-3 py-1.5 text-sm rounded-lg text-gray-600 hover:bg-gray-100"
        >
          Скасувати
        </button>
      </div>
      {parentId === null && (
        <p className="text-xs text-gray-500 pb-1.5 pr-2">
          Якщо це покоління, код починайте з років, наприклад «2027-2030»;
          відкритий діапазон теж можна («2025-» або «2025 - ...»): без такого
          коду EPC не розпізнає вузол як покоління. Для звичайного розділу код
          можна лишати порожнім.
        </p>
      )}
    </div>
  );

  const handleDropOnNode = async (target: SchematicTreeNode) => {
    if (TREE_FROM_CATALOG) { setError(TREE_FROM_CATALOG_MSG); return; }
    const sourceId = dragNodeId;
    setDragNodeId(null);
    setDragNodeOverId(null);
    if (sourceId == null || sourceId === target.id || treeBusyId !== null) return;
    const siblings = [...(treeByParent.get(target.parent_id ?? null) || [])];
    const from = siblings.findIndex((item) => item.id === sourceId);
    const to = siblings.findIndex((item) => item.id === target.id);
    if (from < 0 || to < 0) return;
    const [moved] = siblings.splice(from, 1);
    siblings.splice(to, 0, moved);
    setTreeBusyId(sourceId);
    try {
      await api.reorderSchematicNodes(
        siblings.map((item, i) => ({
          id: item.id,
          sort_order: (siblings.length - i) * 10,
        }))
      );
      await refreshCategoryTreeData(false);
    } catch (dropError) {
      const msg = dropError instanceof Error ? dropError.message : '';
      setError(msg ? `Не вдалося змінити порядок: ${msg}` : 'Не вдалося змінити порядок');
    } finally {
      setTreeBusyId(null);
    }
  };

  const renderTreeNode = (
    node: SchematicTreeNode,
    siblings: SchematicTreeNode[],
    depth: number,
    parent?: SchematicTreeNode | null
  ): React.ReactNode => {
    const index = siblings.findIndex((s) => s.id === node.id);
    const busy = treeBusyId !== null;
    const isGeneration = depth === 0 && isGenerationCode(node.code);
    // Червона підсвітка - тільки вузол, який адміністратор реально обрав
    // кліком. Автопідставлене покоління після розкриття моделі не світиться.
    // Єдине джерело правди вибору: червона назва і синя підкладка рядка
    // читають одну й ту саму перевірку - строка, обрана останнім кліком.
    const isSelectedTreeNode = selectedTreeNodeId === node.id;
    const isActiveGeneration = isGeneration && isSelectedTreeNode;
    const selectGenerationNode = () => {
      if (!isGeneration) return;
      clearReparentHighlight();
      setSelectedTreeNodeId(node.id);
      setFilterGeneration(deriveGenerationForTreeNode(node.id));
      setFilterSection('');
      setFilterSubsystem('');
    };
    // Список схем під деревом фільтрується від вибраного вузла дерева:
    // розділ під поколінням (або плоский корінь) - самі його схеми,
    // вузол під розділом - схеми цієї підсистеми в розділі батька.
    const parentIsGeneration = parent
      ? isGenerationCode(parent.code)
      : false;
    const selectTreeNodeForList = () => {
      clearReparentHighlight();
      setSelectedTreeNodeId(node.id);
      // Покоління ЗАВЖДИ виводимо з ланцюга предків цього вузла: інакше
      // у запит іде stale-покоління попереднього кліку по кореню покоління.
      setFilterGeneration(deriveGenerationForTreeNode(node.id));
      if (parentIsGeneration || !parent) {
        setFilterSection(node.name);
        setFilterSubsystem('');
      } else {
        setFilterSection(parent.name);
        setFilterSubsystem(node.name);
      }
    };
    const isActiveListNode = !isGeneration && isSelectedTreeNode;
    const children = treeByParent.get(node.id) || [];
    const isCollapsed =
      children.length > 0 &&
      (collapsedNodeIds == null || collapsedNodeIds.includes(node.id));
    const iconBtn =
      'p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-30 disabled:pointer-events-none shrink-0';
    // Фото вузла за photo_placement: left - як раніше, зліва від стрілки;
    // none - без фото взагалі; right - після назви, перед кнопками дій;
    // top/bottom - мініатюра над/під рядком; photo - великий блок над рядком.
    const photoPlacement = resolvePhotoPlacement(node.photo_placement);
    const renderNodeThumb = () =>
      node.image ? (
        <img
          src={node.image}
          alt=""
          className="w-10 h-10 rounded-lg object-cover border border-gray-200 shrink-0"
        />
      ) : (
        <div className="w-10 h-10 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center shrink-0 text-gray-400">
          <ImagePlus size={16} />
        </div>
      );
    const renderNodePhotoStrip = (big: boolean) => (
      <div style={{ paddingLeft: 8 + depth * 24 }} className="pr-2 pt-1.5">
        {big ? (
          <div className="w-full h-28 rounded-lg border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden">
            {node.image ? (
              <img src={node.image} alt="" className="max-w-full max-h-full w-auto h-auto object-contain" />
            ) : (
              <div className="text-gray-400">
                <ImagePlus size={24} />
              </div>
            )}
          </div>
        ) : node.image ? (
          <img
            src={node.image}
            alt=""
            className="h-20 w-auto max-w-full rounded-lg object-contain border border-gray-200"
          />
        ) : (
          <div className="w-10 h-10 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-400">
            <ImagePlus size={16} />
          </div>
        )}
      </div>
    );
    return (
      <div key={node.id}>
        {(photoPlacement === 'top') && renderNodePhotoStrip(false)}
        {(photoPlacement === 'photo') && renderNodePhotoStrip(true)}
        <div
          className={`flex items-center gap-2 py-1.5 pr-2 rounded-lg hover:bg-gray-50 transition-all duration-500 ${
            dragNodeOverId === node.id ? 'ring-2 ring-blue-300 bg-blue-50' : ''
          } ${
            isSelectedTreeNode && dragNodeOverId !== node.id
              ? 'bg-blue-50'
              : ''
          } ${reparentHighlightId === node.id ? 'ring-2 ring-amber-400 bg-amber-50' : ''}`}
          style={{ paddingLeft: 8 + depth * 24 }}
          onDragOver={(e) => {
            if (dragNodeId == null || dragNodeId === node.id) return;
            const siblings = treeByParent.get(node.parent_id ?? null) || [];
            if (!siblings.some((item) => item.id === dragNodeId)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setDragNodeOverId(node.id);
          }}
          onDragLeave={() =>
            setDragNodeOverId((prev) => (prev === node.id ? null : prev))
          }
          onDrop={(e) => {
            e.preventDefault();
            void handleDropOnNode(node);
          }}
        >
          {!TREE_FROM_CATALOG && (
            <span
              draggable={!busy}
              title="Перетягнути, щоб змінити порядок"
              aria-label="Перетягнути, щоб змінити порядок"
              data-testid={`epc-tree-drag-${node.id}`}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(node.id));
                setDragNodeId(node.id);
              }}
              onDragEnd={() => {
                setDragNodeId(null);
                setDragNodeOverId(null);
              }}
              className={`shrink-0 cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 ${
                busy ? 'opacity-30 pointer-events-none' : ''
              }`}
            >
              <GripVertical size={16} />
            </span>
          )}
          {photoPlacement === 'left' && renderNodeThumb()}
          {children.length > 0 ? (
            <button
              type="button"
              title={isCollapsed ? 'Розгорнути' : 'Згорнути'}
              aria-label={isCollapsed ? 'Розгорнути' : 'Згорнути'}
              data-testid={`epc-tree-toggle-${node.id}`}
              aria-expanded={!isCollapsed}
              onClick={() => {
                setNodeCollapsed(node.id, !isCollapsed);
                selectGenerationNode();
              }}
              className="p-1 rounded text-gray-500 hover:bg-gray-100 hover:text-gray-800 shrink-0"
            >
              {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            </button>
          ) : (
            <span className="w-6 shrink-0" />
          )}
          {editingSubId === node.id ? (
            <span className="flex items-center gap-1 flex-1 min-w-0">
              <input
                autoFocus
                value={editingSubName}
                onChange={(e) => setEditingSubName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleRenameTreeSubcategory(node);
                  if (e.key === 'Escape') setEditingSubId(null);
                }}
                className="flex-1 min-w-[120px] px-2 py-1 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                title="Зберегти назву"
                onClick={() => void handleRenameTreeSubcategory(node)}
                disabled={busy}
                className={iconBtn}
              >
                <Check size={14} />
              </button>
              <button
                title="Скасувати"
                onClick={() => setEditingSubId(null)}
                className={iconBtn}
              >
                <X size={14} />
              </button>
            </span>
          ) : (
            <span className="flex-1 min-w-0">
              <span
                className={
                  isGeneration
                    ? `text-sm break-words cursor-pointer ${
                        isActiveGeneration
                          ? 'text-red-600 font-semibold'
                          : 'text-gray-800'
                      }`
                    : `text-sm break-words cursor-pointer ${
                        isActiveListNode
                          ? 'text-red-600 font-semibold'
                          : 'text-gray-800'
                      }`
                }
                title={
                  isGeneration ? 'Показати схеми цього покоління' : 'Показати схеми цього вузла'
                }
                onClick={isGeneration ? selectGenerationNode : selectTreeNodeForList}
              >
                {node.name}
              </span>
              {/* Підпису «покоління» немає ні в якого вузла - власнику вона
                  зайва. Для справжнього покоління лишається лише код із
                  роками, як у сусідніх вузлів; ТЕСТ без коду обходиться
                  без підпису, як і раніше. */}
              {node.code && (
                <span className="ml-2 text-xs text-gray-400">{node.code}</span>
              )}
            </span>
          )}
          {photoPlacement === 'right' && renderNodeThumb()}
          {!TREE_FROM_CATALOG && (<>
          <button
            title="Вище"
            onClick={() => void handleMoveTreeSubcategory(node, -1)}
            disabled={busy || index <= 0}
            className={iconBtn}
          >
            <ArrowUp size={14} />
          </button>
          <button
            title="Нижче"
            onClick={() => void handleMoveTreeSubcategory(node, 1)}
            disabled={busy || index < 0 || index >= siblings.length - 1}
            className={iconBtn}
          >
            <ArrowDown size={14} />
          </button>
          <button
            title="Редагувати розділ"
            aria-label="Редагувати розділ"
            onClick={() => openNodeEditor(node)}
            disabled={busy}
            className={iconBtn}
          >
            <Edit2 size={14} />
          </button>
          <button
            type="button"
            data-testid={`epc-tree-reparent-${node.id}`}
            onClick={() => openReparentPicker(node)}
            disabled={busy}
            className={iconBtn}
            title={
              isGeneration
                ? 'Покоління рухається лише в межах своєї моделі'
                : 'Перемістити розділ під інший розділ або на верхній рівень'
            }
            aria-label="Перемістити розділ"
          >
            <Move size={14} />
          </button>
          <label
            title="Завантажити фото вузла"
            className={`${iconBtn} ${busy ? 'pointer-events-none' : 'cursor-pointer'}`}
          >
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                void handleTreeSubcategoryPhoto(node, e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <Upload size={14} />
          </label>
          <button
            type="button"
            title="Додати схему саме в цей вузол"
            data-testid={`epc-tree-add-schematic-${node.id}`}
            onClick={() => handleCreateInTreeNode(node)}
            disabled={busy}
            className="px-2 py-1 rounded-lg text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 disabled:opacity-30 disabled:pointer-events-none shrink-0 flex items-center gap-1"
          >
            <ImagePlus size={14} />
            Додати схему
          </button>
          <button
            title="Додати вкладений розділ"
            onClick={() => {
              if (creatingUnder !== node.id && isCollapsed) {
                setNodeCollapsed(node.id, false);
              }
              setCreatingUnder(creatingUnder === node.id ? undefined : node.id);
              setNewSubName('');
              setNewSubCode('');
            }}
            disabled={busy}
            className={iconBtn}
          >
            <Plus size={14} />
          </button>
          <button
            title="Видалити розділ"
            onClick={() => void handleDeleteTreeSubcategory(node)}
            disabled={busy}
            className={`${iconBtn} hover:text-red-600`}
          >
            <Trash2 size={14} />
          </button>
          </>)}
        </div>
        {(photoPlacement === 'bottom') && renderNodePhotoStrip(false)}
        {creatingUnder === node.id && renderTreeCreateRow(node.id, depth + 1)}
        {!isCollapsed &&
          children.map((child) => renderTreeNode(child, children, depth + 1, node))}
      </div>
    );
  };

  const activeSectionGroup = filterSections.find((item) => item.section === filterSection);
  const activeSubsystems = activeSectionGroup?.subsystems || [];
  // Власник звик бачити схеми одразу після вибору розділу; підсистеми
  // працюють як фільтр, а не як обовʼязковий крок.
  const needsSubsystemPick = false;
  // Режими «Усі схеми» і «Без категорії» показують список одразу: у них немає
  // кроку розділу. Без цього власник бачив «Оберіть модель», хоча схеми є.
  const isAllSchemes = filterModel === ALL_MODELS_KEY;
  // Кліком обраний саме корінь покоління: його власний вміст показуємо
  // одразу, без другого кліку по вкладеному розділу.
  const selectedTreeNodeEntry =
    selectedTreeNodeId != null ? schematicNodeIndex.get(selectedTreeNodeId) : undefined;
  const isSelectedGenerationRoot = Boolean(
    selectedTreeNodeEntry &&
      selectedTreeNodeEntry.parentId == null &&
      isGenerationCode(selectedTreeNodeEntry.code)
  );
  const canShowSchemes =
    Boolean(searchQuery) ||
    isAllSchemes ||
    filterOrphans ||
    isSelectedGenerationRoot ||
    (Boolean(filterSection) && !needsSubsystemPick) ||
    // Шапка моделі без обраного розділу: вантажимо схеми моделі цілком
    // (піддерево моделі), щоб панель чесно показувала список і число,
    // а не підказку «додайте першу схему» за наявних схем у дереві.
    // Покоління при цьому має бути resolved (або моделей поколінь одна).
    Boolean(
      filterModel &&
        filterModel !== ALL_MODELS_KEY &&
        (!needsGeneration || filterGeneration)
    );
  // Панель рівня всієї моделі: жодного вузла не обрано, розділ не задано.
  const isModelScopePanel = Boolean(
    filterModel &&
      filterModel !== ALL_MODELS_KEY &&
      !filterSection &&
      !isSelectedGenerationRoot &&
      !searchQuery &&
      !filterOrphans &&
      !isAllSchemes &&
      (!needsGeneration || filterGeneration)
  );
  // Активні фільтри списку - для плашки «0 за активним фільтром» у пошуку.
  const activeFilterLabels: string[] = [];
  if (filterModel && filterModel !== ALL_MODELS_KEY) activeFilterLabels.push(filterModel);
  if (filterGeneration) activeFilterLabels.push(filterGeneration);
  if (filterSection) activeFilterLabels.push(filterSection);
  if (filterSubsystem) activeFilterLabels.push(filterSubsystem);
  if (filterOrphans) activeFilterLabels.push('Без категорії');
  const resetListFiltersKeepingSearch = () => {
    setSelectedLandingModelName(null);
    setFilterModel(ALL_MODELS_KEY);
    setFilterGeneration('');
    setFilterSection('');
    setFilterSubsystem('');
    setFilterOrphans(false);
    setSelectedTreeNodeId(null);
    setShowAllOfSection(false);
  };

  useEffect(() => {
    if (searchQuery) {
      loadSchematics();
      return;
    }
    if (!canShowSchemes) {
      // Скасовуємо можливий рейс: пізня відповідь не поверне список
      // у панель, яку щойно очистили.
      schematicsLoadSeqRef.current += 1;
      schematicsAbortRef.current?.abort();
      setSchematics([]);
      setLoading(false);
      return;
    }
    loadSchematics();
  }, [
    filterModel,
    filterGeneration,
    filterSection,
    filterSubsystem,
    searchQuery,
    showAllOfSection,
    filterOrphans,
    selectedTreeNodeId,
  ]);

  // Розділи беремо з підкатегорій каталогу обраної категорії.
  // Зміна авто скидає глибші кроки, щоб не було стану «авто одне, розділ інший».
  useEffect(() => {
    // Глибші кроки скидаємо лише коли вузол явно НЕ обрано. Derivation
    // покоління при кліку по вузлу (плоскі розділи Model X, чуже покоління)
    // змінює filterGeneration у тому самому батчі, що й розділ: без цього
    // guard ефект повертав section у '' одразу після кліку - порожня панель.
    if (selectedTreeNodeId == null) {
      setFilterSection('');
      setFilterSubsystem('');
      setShowAllOfSection(false);
    }
    const category = modelOptions.find((o) => o.category === filterModel);
    if (!filterModel || !category) {
      setFilterSections([]);
      return;
    }
    if (needsGeneration && !filterGeneration) {
      // Спершу рік/покоління, потім розділи - інакше список змішаний.
      setFilterSections([]);
      return;
    }
    let cancelled = false;
    api
      .getSchematicSectionOptions(
        category.category_id,
        needsGeneration ? filterGeneration : undefined
      )
      .then((sections) => {
        if (!cancelled) setFilterSections(sections);
      });
    return () => {
      cancelled = true;
    };
  }, [filterModel, filterGeneration, modelOptions, needsGeneration]);

  // Каталог товарів вантажимо один раз: раніше він перезавантажувався на кожен
  // символ у пошуку списку схем, через що модалка «прив'язати товар» висла.
  useEffect(() => {
    loadCatalogProducts();
  }, []);

  const loadModelOptions = async () => {
    try {
      const options = await api.getSchematicModelOptions();
      setModelOptions(options);
      setOptionsError(null);
      return options;
    } catch (err: any) {
      setOptionsError(err.message || 'Не вдалося завантажити моделі з категорій');
      return [];
    }
  };

  // Попередження: схеми без прив'язки до каталогу і з втраченим шляхом.
  // Бекенд уже вміє віддавати їх окремим списком (unassigned=true).
  const loadOrphanSchematics = async () => {
    try {
      const data = await api.getSchematics({ unassigned: true });
      setOrphanSchematics(data || []);
    } catch {
      // Панель попереджень не критична: мовчки лишаємо попередній стан.
    }
  };

  const loadSchematics = async () => {
    // Sequence-guard: лише останній виклик застосовує результат.
    // Попередній запит додатково скасовуємо AbortController-ом.
    const seq = ++schematicsLoadSeqRef.current;
    schematicsAbortRef.current?.abort();
    const controller = new AbortController();
    schematicsAbortRef.current = controller;
    try {
      setLoading(true);
      void loadOrphanSchematics();
      const includeAll = filterModel === ALL_MODELS_KEY;
      // Без обраного вузла дерева покоління фільтра - лише дефолт лендингу
      // моделі: у scope всієї моделі generation у запит не шлемо взагалі.
      const omitGenerationScope =
        !filterOrphans && !searchQuery && selectedTreeNodeId == null;
      // Обрано вузол дерева: схеми беремо за прив'язкою (піддерево id нижче),
      // а не за текстом розділу - після нового рівня в каталозі текст розділу
      // схеми = верхній вузол, і за назвою нижчого вузла список був порожній.
      const byNode =
        selectedTreeNodeId != null && !searchQuery && !filterOrphans && !includeAll;
      const data = await api.getSchematics({
        model: includeAll ? undefined : filterModel || undefined,
        generation:
          includeAll || !needsGeneration || omitGenerationScope || byNode
            ? undefined
            : filterGeneration || undefined,
        section: includeAll || byNode ? undefined : filterSection || undefined,
        q: searchQuery || undefined,
        unassigned: filterOrphans || undefined,
        include_all: includeAll || undefined,
        signal: controller.signal
      });
      if (seq !== schematicsLoadSeqRef.current) return;
      // Порівнюємо БЕЗ урахування регістру/пробілів: назва підсистеми в схемі —
      // вільний текст («Передній приводний блок»), а в каталозі підкатегорії
      // часто великими літерами («ПЕРЕДНІЙ ПРИВОДНИЙ БЛОК»). Строге ===
      // давало порожній список («Схем не знайдено»), хоча на сайті схема є.
      const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
      let filtered = data;
      if (filterSubsystem && !byNode) {
        filtered = filtered.filter((item) => norm(item.subsystem) === norm(filterSubsystem));
      }
      // Панель обраного вузла = схеми його ПІДДЕРЕВА (сам вузол + усі
      // нащадки за id), а не лише прямі схеми: у коренів поколінь прямих
      // схем немає, живі лежать у розділах нижче. Fallback subcategory_id
      // для схем без schematic_node_id - як у старому audit-fix.
      // Неприв'язані (обидва id порожні) лишаємо тільки коли бекенд уже
      // відфільтрував за розділом (filterSection заданий); без розділу
      // (корінь покоління) неприв'язана схема в піддерево не входить.
      if (byNode && selectedSubtreeNodeIds) {
        const subtreeIds = selectedSubtreeNodeIds;
        filtered = filtered.filter((item) => {
          const boundId = item.schematic_node_id ?? item.subcategory_id ?? null;
          return boundId != null && subtreeIds.has(boundId);
        });
      }
      setSchematics(filtered);
    } catch (err: any) {
      if (seq !== schematicsLoadSeqRef.current) return;
      if (err?.name === 'AbortError') return;
      setError(err.message || 'Помилка завантаження схем');
    } finally {
      if (seq === schematicsLoadSeqRef.current) setLoading(false);
    }
  };

  /** Спершу показуємо новий порядок локально, потім пишемо його в API */
  const persistSchematicOrder = async (ordered: SchematicSummary[]) => {
    setSchematics(ordered);
    try {
      await api.reorderSchematics(ordered.map((item) => item.id));
      setSuccessMsg('Порядок схем збережено');
      window.setTimeout(() => setSuccessMsg(null), 2500);
    } catch (err: any) {
      setError(err.message || 'Не вдалося зберегти порядок схем');
      loadSchematics();
    }
  };

  const moveSchematic = (id: number, direction: -1 | 1) => {
    const from = schematics.findIndex((item) => item.id === id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= schematics.length) return;
    const ordered = [...schematics];
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    void persistSchematicOrder(ordered);
  };

  const dropSchematicOn = (targetId: number) => {
    const sourceId = dragSchemeId;
    setDragSchemeId(null);
    setDragSchemeOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const from = schematics.findIndex((item) => item.id === sourceId);
    const to = schematics.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const ordered = [...schematics];
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    void persistSchematicOrder(ordered);
  };

  const loadCatalogProducts = async () => {
    try {
      setCatalogLoading(true);
      const products = await api.getProducts();
      setCatalogProducts(products || []);
    } catch (err) {
      console.error('Failed to load products for link:', err);
    } finally {
      setCatalogLoading(false);
    }
  };

  /**
   * Товар підходить під схему? `category` у товару — список моделей через кому.
   * Приймаємо кілька варіантів: і точну категорію схеми («Model 3 Highland»),
   * і базову модель («Model 3») — товар для всієї лінійки теж підходить.
   */
  const productMatchesModel = (product: Product, models: string[]) => {
    const wanted = models.map((m) => (m || '').trim().toLowerCase()).filter(Boolean);
    if (wanted.length === 0) return true;
    const tokens = (product.category || '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean);
    if (tokens.length > 0) return tokens.some((token) => wanted.includes(token));
    // Якщо модель у товару не заповнена — шукаємо в назві
    const name = (product.name || '').toLowerCase();
    return wanted.some((model) => name.includes(model));
  };

  /**
   * Точна перевірка за КАТАЛОГОМ: товар лежить у підкатегорії, підкатегорія —
   * у категорії-моделі. Це надійніше за вільний текст `product.category`,
   * який міг розходитись із реальним деревом каталогу.
   */
  /**
   * Збіг за БУДЬ-ЯКОЮ підкатегорією товару (основна + лінки в інші моделі).
   * Загальні позиції (напр. «Комплект...» для Model 3/Y/Juniper/Highland) лежать
   * одразу в кількох моделях: класифікація лише за першою підкатегорією ховає
   * товар з області «Уся модель», хоча він там реально є. Якщо жоден id
   * не резолвиться в дерево каталогу — відкат до текстової перевірки, як раніше.
   */
  const productMatchesModelAnyPlacement = (product: Product, models: string[]) => {
    const wanted = models.map((m) => (m || '').trim().toLowerCase()).filter(Boolean);
    if (wanted.length === 0) return true;
    const ids = [
      ...(product.subcategory_ids || []),
      ...(product.subcategory_id ? [product.subcategory_id] : []),
    ];
    let resolvedAny = false;
    for (const id of ids) {
      const entry = subcategoryIndex.get(id);
      if (!entry) continue;
      resolvedAny = true;
      if (wanted.includes(entry.categoryName.toLowerCase())) return true;
    }
    if (!resolvedAny) return productMatchesModel(product, models);
    return false;
  };

  /**
   * Прибирає всі розділювачі з артикулів: «1771474-00-K» → «177147400k».
   * У каталозі номери часто без дефісів, тому пошук має бути нечутливим до них.
   */
  const normalizeCode = (value?: string) =>
    (value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // Фільтр каталогу рахуємо один раз на зміну, а не двічі щорендера
  const filteredCatalogProducts = useMemo(() => {
    if (!editingSchematic) return [];

    // Фільтруємо СТРОГО за категорією схеми: якщо схема для «Model 3 Highland»,
    // показуємо лише товари цієї категорії — товари «Model 3» НЕ домішуємо.
    // Так само й навпаки: категорії не змішуються.
    const modelScope = [formCategory || editingSchematic.model].filter(Boolean);

    const raw = productSearchQuery.trim().toLowerCase();
    // Пошук не залежить від порядку слів: «захист переднього бампера»
    // знаходить «Захист нижній переднього бампера» — усі слова мають бути
    // присутні, але в будь-якому місці й порядку.
    const tokens = raw.split(/\s+/).filter(Boolean);
    const code = normalizeCode(productSearchQuery);

    return catalogProducts.filter((product) => {
      if (onlyInStock && !product.inStock) return false;

      // Фільтр покоління - лише в області «Ця підсистема»; «Уся модель» - усі покоління.
      if (
        schematicGenerationNode &&
        generationBranchProducts > 0 &&
        pickerScope === 'node' &&
        filterBySchematicModel &&
        !productWithinGeneration(product, schematicGenerationNode.id)
      ) {
        return false;
      }

      // Область пошуку: товари точок схем цієї підсистеми, уся модель або все
      if (pickerScope === 'node' && nodeProductIds.length > 0) {
        if (!nodeProductIds.includes(product.id)) return false;
      } else if (pickerScope !== 'all' && filterBySchematicModel) {
        // Каталог — джерело істини. Вільний текст лишаємо запасним варіантом
        // лише для товарів, які ще не розкладені по підкатегоріях.
        // Перевіряємо ВСІ підкатегорії товару: загальні позиції для кількох
        // моделей інакше ховаються, якщо їхня основна підкатегорія — інша модель.
        if (!productMatchesModelAnyPlacement(product, modelScope)) return false;
      }
      if (tokens.length === 0) return true;

      const haystack = [
        product.name,
        product.description,
        product.search_keywords,
        product.detail_number,
        product.cross_number,
        product.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (tokens.every((token) => haystack.includes(token))) return true;

      // Артикули порівнюємо ще й без дефісів: «1771474-00-K» → «177147400k»
      if (!code) return false;
      const codes = [product.detail_number, product.cross_number, product.id].map(normalizeCode);
      return codes.some((value) => value.includes(code)) || normalizeCode(product.name).includes(code);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    catalogProducts,
    productSearchQuery,
    filterBySchematicModel,
    editingSchematic?.model,
    formCategory,
    pickerScope,
    nodeProductIds,
    onlyInStock,
    schematicGenerationNode,
    generationBranchProducts,
    subcategoryIndex,
  ]);

  /** Копіює точку в буфер разом із номером, парт-номером і варіантами. */
  const handleCopyHotspot = (index: number) => {
    if (!editingSchematic) return;
    const source = editingSchematic.hotspots[index];
    if (!source) return;
    setPointClipboard({ ...source, variants: (source.variants || []).map((v) => ({ ...v })) });
    setSuccessMsg(`Точку #${source.number} скопійовано. Натисніть ⌘V, щоб вставити копію.`);
  };

  /**
   * Вставляє копію скопійованої точки.
   *
   * Номер НЕ змінюємо: та сама деталь у різних місцях схеми позначається тим
   * самим номером — саме для цього й потрібна копія. Парт-номер, назва та
   * варіанти теж переносяться як є.
   */
  const handlePasteHotspot = (source?: SchematicHotspot | null) => {
    if (!editingSchematic) return;
    const original = source || pointClipboard;
    if (!original) return;

    const copy: SchematicHotspot = {
      ...original,
      id: undefined,
      x: Math.min(99.5, Math.max(0.5, Number((original.x + 5).toFixed(1)))),
      y: Math.min(99.5, Math.max(0.5, Number((original.y + 5).toFixed(1)))),
      variants: (original.variants || []).map((v) => ({ ...v, id: undefined })),
    };

    const updated = [...editingSchematic.hotspots, copy];
    setEditingSchematic({ ...editingSchematic, hotspots: updated });
    setSelectedHotspotIdx(updated.length - 1);
    // Одразу вмикаємо режим розміщення: клік по схемі поставить копію точно
    setIsRepositioningMode(true);
    setSuccessMsg(
      `Точку #${copy.number} вставлено (номер збережено). Клікніть на схемі, щоб поставити її в потрібне місце.`
    );
  };

  /** Дублює точку одним кліком (те саме, що ⌘C + ⌘V). */
  const handleDuplicateHotspot = (index: number) => {
    if (!editingSchematic) return;
    const source = editingSchematic.hotspots[index];
    if (!source) return;
    handlePasteHotspot(source);
  };

  /**
   * Скидає тимчасовий стан редактора схеми: буфер копійованої точки та режим
   * переміщення. Викликається при відкритті схеми та при виході з редактора,
   * інакше після «копіювати → вставити → зберегти → вийти → зайти знову»
   * лишався активним режим переміщення, і клік по схемі рухав точку #1
   * замість того, щоб додати нову.
   */
  const resetEditorTransientState = () => {
    setPointClipboard(null);
    setIsRepositioningMode(false);
  };

  // Редактор - окремий вид замість списку: гарантовано показуємо його початок.
  // Без цього після глибокого скролу лендингу/панелі/карток у <main> користувач
  // опинявся десь усередині або внизу редактора і не бачив його верху.
  const scrollMainToTop = () => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        window.scrollTo(0, 0);
        document.querySelector('main')?.scrollTo({ top: 0 });
      }, 30);
    });
  };

  const closeEditor = () => {
    resetEditorTransientState();
    setEditingSchematic(null);
    scrollMainToTop();
  };

  // Спільне відкриття порожньої форми: шлях уже підставлено й прив'язано
  // до конкретного вузла (formSubcategoryId), назви лишаються редаговані.
  const openBlankSchematic = (values: {
    model: string;
    generation: string;
    section: string;
    subsystem: string;
    category: string;
    nodeId: number | null;
  }) => {
    const blank: Schematic = {
      id: 0,
      // Назва схеми здебільшого = назва підкатегорії: підставляємо, можна змінити.
      title: values.subsystem || values.section || '',
      model: values.model || '',
      generation: values.generation || '',
      section: values.section || '',
      subsystem: values.subsystem || '',
      image_url: '',
      sort_order: 1,
      hotspots: []
    };
    setIsNew(true);
    setFormSubcategoryId(values.nodeId);
    setFormCategory(values.category || '');
    // Значення прийшли зі списків каталогу - тримаємо режим вибору зі списку,
    // інакше розділ поїхав би у ручне поле й міг розійтися з каталогом.
    setSectionMode('catalog');
    setSubsystemMode('catalog');
    resetEditorTransientState();
    setEditingSchematic(blank);
    scrollMainToTop();
    setSelectedHotspotIdx(null);
    loadedSnapshot.current = JSON.stringify(blank);
    offerDraftIfAny(0, blank);
  };

  // Вузол, який відповідає поточному фільтрові шлях модель → покоління →
  // розділ → підсистема. Потрібен верхній кнопці «Додати схему», щоб схема
  // одразу прив'язувалась до вузла, а не лише до текстових назв.
  const resolveTreeNodeIdForFilters = (): number | null => {
    // Вузол, обраний у дереві, - за id: однакові назви не плутаються.
    if (selectedTreeNodeId != null && schematicNodeIndex.has(selectedTreeNodeId)) {
      return selectedTreeNodeId;
    }
    const option = modelOptions.find((o) => o.category === filterModel);
    const model =
      schematicTreeModels.find((m) => m.name === filterModel) ||
      schematicTreeModels.find((m) => m.id === option?.category_id);
    if (!model) return null;
    const byId = new Map<number, SchematicTreeNode>(
      (model.nodes || []).map((n) => [n.id, n] as const)
    );
    const parentOf = (n: SchematicTreeNode) => (n.parent_id ? byId.get(n.parent_id) : undefined);
    if (filterSubsystem) {
      // Однакові розділ і підсистема є в кількох поколіннях - звіряємо й покоління.
      const hit = (model.nodes || []).find((n) => {
        const section = parentOf(n);
        if (n.name !== filterSubsystem || section?.name !== filterSection) return false;
        const generation = parentOf(section);
        return !filterGeneration || !generation || generation.name === filterGeneration;
      });
      if (hit) return hit.id;
    }
    if (filterSection) {
      const hit = (model.nodes || []).find(
        (n) =>
          n.name === filterSection &&
          (!parentOf(n) || parentOf(n)?.name === filterGeneration)
      );
      if (hit) return hit.id;
    }
    if (filterGeneration) {
      const hit = (model.nodes || []).find(
        (n) => n.name === filterGeneration && !parentOf(n)
      );
      if (hit) return hit.id;
    }
    return -model.id;
  };

  // «Додати схему» саме в цей вузол дерева - як «додати товар» у категоріях.
  const handleCreateInTreeNode = (node: SchematicTreeNode) => {
    const placement = placementForSubcategory(node.id);
    const category = placement?.category || activeSchematicModel?.name || filterModel;
    if (!placement && !activeSchematicModel) {
      setError('Не вдалося визначити шлях цього вузла. Оновіть сторінку і спробуйте ще раз.');
      return;
    }
    const nodeIsGeneration =
      !node.parent_id && isGenerationCode(node.code);
    const generation = nodeIsGeneration ? node.name : placement?.generation || '';
    setExpandedModelName(category);
    setFilterModel(category);
    // Фільтр списку: покоління строго з ланцюга предків вузла (без fallback
    // placement для плоских вузлів); у формі лишаємо placement-generation.
    setFilterGeneration(deriveGenerationForTreeNode(node.id));
    setFilterSection(placement?.section || '');
    setFilterSubsystem(placement?.subsystem || '');
    setSelectedTreeNodeId(node.id);
    setShowCategoryTree(true);
    openBlankSchematic({
      model: placement?.model || '',
      generation,
      section: placement?.section || '',
      subsystem: placement?.subsystem || '',
      category,
      nodeId: node.id,
    });
  };

  // «Додати схему» на рівні самої моделі (рядок лендингу).
  const handleCreateInModel = (option: SchematicModelOption) => {
    const treeModel = schematicTreeModels.find((m) => m.id === option.category_id);
    const generation =
      (filterModel === option.category && needsGeneration && filterGeneration) ||
      option.generation ||
      '';
    setExpandedModelName(option.category);
    setFilterModel(option.category);
    setFilterGeneration(generation);
    setFilterSection('');
    setFilterSubsystem('');
    setSelectedTreeNodeId(null);
    setShowCategoryTree(true);
    openBlankSchematic({
      model: option.model,
      generation,
      section: '',
      subsystem: '',
      category: option.category,
      nodeId: treeModel ? -treeModel.id : null,
    });
  };

  // Цілі для переміщення схеми: кожен вузол дерева з повним шляхом.
  // Код вузла (для поколінь - роки, напр. 1997-2001 і 2001-2010) показуємо
  // прямо в підписі, інакше дві «5» не відрізнити одна від одної.
  type MoveTargetOption = { id: number; label: string; depth: number };
  const moveTargetOptions: MoveTargetOption[] = useMemo(() => {
    const out: MoveTargetOption[] = [];
    for (const model of schematicTreeModels) {
      out.push({ id: -model.id, label: `${model.name} - сама модель`, depth: 0 });
      const byParent = new Map<number | null, SchematicTreeNode[]>();
      for (const node of model.nodes || []) {
        const bucket = byParent.get(node.parent_id ?? null) || [];
        bucket.push(node);
        byParent.set(node.parent_id ?? null, bucket);
      }
      const walk = (parentId: number | null, segments: string[], depth: number) => {
        for (const node of byParent.get(parentId) || []) {
          const segment = node.code ? `${node.name} (${node.code})` : node.name;
          const next = [...segments, segment];
          out.push({ id: node.id, label: next.join(' › '), depth });
          walk(node.id, next, depth + 1);
        }
      };
      walk(null, [model.name], 1);
    }
    return out;
  }, [schematicTreeModels]);

  const handleConfirmMoveSchematic = async (skipGenerationWarn = false) => {
    if (!moveTargetSchematic || moveSelectedNodeId == null || moveBusy) return;
    const placement = placementForSubcategory(moveSelectedNodeId);
    if (!placement) {
      setError('Не вдалося визначити шлях обраного вузла. Оновіть сторінку і спробуйте ще раз.');
      return;
    }
    if (!skipGenerationWarn && moveSelectedNodeId >= 0) {
      const titleYears = parseTitleYears(moveTargetSchematic.title);
      const targetGeneration = generationForNodeId(moveSelectedNodeId);
      if (
        titleYears &&
        targetGeneration &&
        targetGeneration.years.start != null &&
        (titleYears.start !== targetGeneration.years.start ||
          titleYears.end !== targetGeneration.years.end)
      ) {
        setMoveWarn({
          title: moveTargetSchematic.title,
          yearsLabel: titleYears.label,
          generationLabel: targetGeneration.label,
          targetLabel:
            moveTargetOptions.find((o) => o.id === moveSelectedNodeId)?.label ||
            placement.category,
        });
        return;
      }
    }
    setMoveWarn(null);
    setMoveBusy(true);
    try {
      const full = await api.getSchematic(moveTargetSchematic.id);
      const isModelLevel = moveSelectedNodeId < 0;
      const modelOption = isModelLevel
        ? modelOptions.find((o) => o.category_id === -moveSelectedNodeId)
        : undefined;
      const targetLabel =
        moveTargetOptions.find((o) => o.id === moveSelectedNodeId)?.label || placement.category;
      await api.updateSchematic(full.id, {
        title: full.title,
        model: placement.model,
        generation: placement.generation || defaultGenerationFor(modelOption),
        section: placement.section,
        subsystem: placement.subsystem,
        image_url: full.image_url,
        sort_order: full.sort_order || 1,
        schematic_node_id: isModelLevel ? null : moveSelectedNodeId,
        schematic_model_id: isModelLevel ? -moveSelectedNodeId : null,
        hotspots: (full.hotspots || []).map((h, i) => ({
          number: h.number || i + 1,
          x: h.x,
          y: h.y,
          part_number: h.part_number || '',
          name: h.name || '',
          product_id: h.product_id || null,
          variants_json: h.variants ? JSON.stringify(h.variants) : h.variants_json || '[]',
          sort_order: h.sort_order ?? i + 1,
        })),
      } as any);
      setSuccessMsg(`Схему «${full.title}» переміщено в: ${targetLabel}`);
      setMoveTargetSchematic(null);
      setMoveSelectedNodeId(null);
      setMoveQuery('');
      loadSchematics();
      void loadOrphanSchematics();
    } catch (moveError) {
      const msg = moveError instanceof Error ? moveError.message : '';
      setError(msg ? `Не вдалося перемістити схему: ${msg}` : 'Не вдалося перемістити схему');
    } finally {
      setMoveBusy(false);
    }
  };

  const handleCreateNew = async () => {
    // Порожня схема, але з підставленим ШЛЯХОМ, який адміністратор уже обрав
    // фільтрами вище: модель → розділ → підсистема. Тоді у формі не треба
    // вдруге шукати ті самі значення - вони вже стоять на своїх місцях.
    // Раніше тут жили залишки «НАРУЖНЫЕ КРЕПЛЕНИЯ / Защита днища», які плутали
    // при створенні, тому підставляємо ЛИШЕ те, що реально обрано у фільтрі.
    const options = modelOptions.length > 0 ? modelOptions : await loadModelOptions();
    const preset = options.find((o) => o.category === filterModel) || null;
    openBlankSchematic({
      model: preset?.model || '',
      generation: (needsGeneration && filterGeneration) || defaultGenerationFor(preset),
      section: filterSection || '',
      subsystem: filterSubsystem || '',
      category: preset?.category || '',
      nodeId: resolveTreeNodeIdForFilters(),
    });
  };

  const handleEdit = async (id: number) => {
    try {
      setLoading(true);
      const data = await api.getSchematic(id);
      const options = modelOptions.length > 0 ? modelOptions : await loadModelOptions();
      const matched = resolveOption(options, data.model, data.generation, (o) =>
        mergedGenerationOptions(o).map((g) => g.name)
      );
      setFormSubcategoryId(data.schematic_node_id ?? (data.schematic_model_id ? -data.schematic_model_id : null) ?? data.subcategory_id ?? null);
      setFormCategory(matched?.category || data.model);
      resetEditorTransientState();
      setEditingSchematic(data);
      // Д8: для існуючої схеми одразу показуємо попередження про різкість
      // за реальними розмірами з API (image_width/image_height). Для
      // картинок >=2000px банера немає. Якщо API розмір не віддав,
      // підхопить onLoad полотна нижче (naturalWidth/naturalHeight).
      setImageQualityHint(null);
      if (data.image_width && data.image_width < 2000 && data.image_height) {
        describeQuality(data.image_width, data.image_height);
      }
      scrollMainToTop();
      setIsNew(false);
      setSelectedHotspotIdx(data.hotspots.length > 0 ? 0 : null);
      loadedSnapshot.current = JSON.stringify(data);
      offerDraftIfAny(id, data);
    } catch (err: any) {
      setError(err.message || 'Помилка завантаження схеми');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('Ви впевнені, що хочете видалити цю схему та всі її точки?')) return;
    try {
      await api.deleteSchematic(id);
      setSuccessMsg('Схему видалено');
      loadSchematics();
    } catch (err: any) {
      setError(err.message || 'Помилка видалення');
    }
  };

  /** Вимірює реальні розміри файлу в браузері */
  const measureImage = (file: File) =>
    new Promise<{ w: number; h: number }>((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve({ w: img.naturalWidth, h: img.naturalHeight });
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        resolve({ w: 0, h: 0 });
        URL.revokeObjectURL(url);
      };
      img.src = url;
    });

  /** Показує підказку про різкість для картинки з відомою роздільністю */
  const describeQuality = (w: number, h: number) => {
    if (!w) return;
    if (w < 2000) {
      setImageQualityHint(
        `Файл ${w}×${h} px. На сайті різко наближається приблизно до ${Math.round(
          Math.max(100, (w / 700) * 100)
        )}%, далі буде розмито. Для глибокого збільшення краще ${2000}–3000 px.`
      );
    } else {
      setImageQualityHint(
        `Файл ${w}×${h} px — різке наближення до ~${Math.round((w / 700) * 100)}%. Добре!`
      );
    }
  };

  const handleUploadFromUrl = async () => {
    const url = imageUrlInput.trim();
    if (!url || !editingSchematic) return;
    try {
      setUploadingByUrl(true);
      setError(null);
      const res = await api.uploadSchematicImageFromUrl(url);
      setEditingSchematic((prev) => (prev ? { ...prev, image_url: res.image_url } : prev));
      setImageUrlInput('');
      setSuccessMsg('Креслення завантажено за посиланням (оригінал, без стиснення)');
      // міряємо роздільність, щоб одразу сказати, до якого масштабу буде різко
      const img = new Image();
      img.onload = () => describeQuality(img.naturalWidth, img.naturalHeight);
      img.src = res.image_url;
    } catch (err: any) {
      setError(err.message || 'Не вдалося завантажити за посиланням');
    } finally {
      setUploadingByUrl(false);
    }
  };

  const uploadSchematicImageFile = async (file: File) => {
    if (!file || !editingSchematic) return;
    try {
      setUploadingImage(true);
      setError(null);
      // Різкість при наближенні на сайті залежить від роздільності файлу
      const { w, h } = await measureImage(file);
      describeQuality(w, h);
      const res = await api.uploadSchematicImage(file);
      setEditingSchematic((prev) => (prev ? { ...prev, image_url: res.image_url } : prev));
      setSuccessMsg('Зображення завантажено (оригінал, без стиснення)');
    } catch (err: any) {
      setError(err.message || 'Помилка завантаження зображення');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await uploadSchematicImageFile(file);
    e.target.value = '';
  };

  // ⌘V / Ctrl+V: картинка з буфера (напр. скопійована з EPC Tesla) одразу
  // завантажується як файл — саме так якість зберігається повністю, бо файл
  // іде з браузера, а не з нашого сервера (Tesla блокує серверні запити).
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!editingSchematic) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            void uploadSchematicImageFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  // Поворот полотна на крок 90 за годинниковою (+) або проти (-). Координати
  // хотспотів не чіпаємо: вони канонічні, а картинка повертається на рендері.
  const rotateSchematicBy = (delta: number) => {
    setEditingSchematic((s) => {
      if (!s) return s;
      const next = (((normalizeRotationDeg(s.rotation_deg) + delta) % 360) + 360) % 360;
      return { ...s, rotation_deg: next };
    });
  };

  const handlePinMouseDown = (idx: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedHotspotIdx(idx);
    setDraggingIdx(idx);
    dragStartPos.current = { x: e.clientX, y: e.clientY };
    hasDragged.current = false;

    // Запам'ятовуємо, у якій саме точці піна натиснули. Без цього пін
    // «стрибав» центром під курсор навіть від найменшого зсуву мишки.
    const container = imageContainerRef.current;
    const hotspot = editingSchematic?.hotspots[idx];
    if (container && hotspot) {
      const rect = container.getBoundingClientRect();
      const displayPoint = canonicalToDisplayPoint(
        hotspot.x,
        hotspot.y,
        normalizeRotationDeg(editingSchematic?.rotation_deg)
      );
      pinDragOffset.current = {
        dx: e.clientX - (rect.left + (displayPoint.x / 100) * rect.width),
        dy: e.clientY - (rect.top + (displayPoint.y / 100) * rect.height),
      };
    } else {
      pinDragOffset.current = { dx: 0, dy: 0 };
    }
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (draggingIdx === null || !imageContainerRef.current || !editingSchematic) return;

      // Поки курсор не відійшов від точки натискання — це клік, а не перетягування.
      // Нічого не рухаємо, інакше пін «стрибає» під курсор.
      const start = dragStartPos.current;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) <= DRAG_THRESHOLD_PX) {
        return;
      }
      hasDragged.current = true;

      const rect = imageContainerRef.current.getBoundingClientRect();
      const offset = pinDragOffset.current || { dx: 0, dy: 0 };
      const xPx = e.clientX - offset.dx - rect.left;
      const yPx = e.clientY - offset.dy - rect.top;

      // Курсор дає дисплейну точку повернутого полотна - переводимо її
      // у канонічні координати, у яких зберігаються піни.
      const displayX = Math.max(0, Math.min(100, (xPx / rect.width) * 100));
      const displayY = Math.max(0, Math.min(100, (yPx / rect.height) * 100));
      const canonical = displayToCanonicalPoint(
        displayX,
        displayY,
        normalizeRotationDeg(editingSchematic.rotation_deg)
      );
      const xPercent = Math.max(0.5, Math.min(99.5, Math.round(canonical.x * 10) / 10));
      const yPercent = Math.max(0.5, Math.min(99.5, Math.round(canonical.y * 10) / 10));

      const updated = [...editingSchematic.hotspots];
      updated[draggingIdx] = {
        ...updated[draggingIdx],
        x: xPercent,
        y: yPercent
      };
      setEditingSchematic({
        ...editingSchematic,
        hotspots: updated
      });
    };

    const handleMouseUp = () => {
      if (draggingIdx !== null) {
        setDraggingIdx(null);
        dragStartPos.current = null;
      }
    };

    if (draggingIdx !== null) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [draggingIdx, editingSchematic]);

  // Canvas click to add a new pin or reposition selected pin
  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!imageContainerRef.current || !editingSchematic) return;
    if (hasDragged.current) {
      hasDragged.current = false;
      return;
    }

    // Клік по схемі забирає фокус з полів форми й переносить його на полотно,
    // щоб ⌘C/⌘V працювали з точками, а не з текстом в інпуті
    focusCanvas();

    const rect = imageContainerRef.current.getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const yPx = e.clientY - rect.top;

    // Клік дає дисплейну точку повернутого полотна - записуємо канонічну.
    const rotationDeg = normalizeRotationDeg(editingSchematic.rotation_deg);
    const displayX = Math.max(0, Math.min(100, (xPx / rect.width) * 100));
    const displayY = Math.max(0, Math.min(100, (yPx / rect.height) * 100));
    const canonical = displayToCanonicalPoint(displayX, displayY, rotationDeg);
    const xPercent = Math.max(0.5, Math.min(99.5, Math.round(canonical.x * 10) / 10));
    const yPercent = Math.max(0.5, Math.min(99.5, Math.round(canonical.y * 10) / 10));

    // If reposition mode is active, move the selected hotspot!
    if (isRepositioningMode && selectedHotspotIdx !== null) {
      const updated = [...editingSchematic.hotspots];
      const pinNum = updated[selectedHotspotIdx]?.number || selectedHotspotIdx + 1;
      updated[selectedHotspotIdx] = {
        ...updated[selectedHotspotIdx],
        x: xPercent,
        y: yPercent
      };
      setEditingSchematic({
        ...editingSchematic,
        hotspots: updated
      });
      setIsRepositioningMode(false);
      setSuccessMsg(`Позицію точки #${pinNum} успішно змінено на [${xPercent}%, ${yPercent}%]!`);
      return;
    }

    // Check if clicked near an existing pin
    const clickedExistingIdx = editingSchematic.hotspots.findIndex(h => {
      const displayPin = canonicalToDisplayPoint(h.x, h.y, rotationDeg);
      const pinX = (displayPin.x / 100) * rect.width;
      const pinY = (displayPin.y / 100) * rect.height;
      const dist = Math.hypot(pinX - xPx, pinY - yPx);
      return dist <= 20;
    });

    if (clickedExistingIdx >= 0) {
      setSelectedHotspotIdx(clickedExistingIdx);
      return;
    }

    // Next pin number
    const maxNum = editingSchematic.hotspots.reduce((acc, h) => Math.max(acc, h.number), 0);
    const newNumber = maxNum + 1;

    const newHotspot: SchematicHotspot = {
      number: newNumber,
      x: xPercent,
      y: yPercent,
      name: `Деталь #${newNumber}`,
      part_number: '',
      sort_order: newNumber,
      variants: [
        {
          name: 'Оригинал новый',
          type: 'original',
          condition: 'new',
          priceUAH: 1000,
          priceUSD: 25,
          inStock: true
        }
      ]
    };

    const updated = [...editingSchematic.hotspots, newHotspot];
    setEditingSchematic({
      ...editingSchematic,
      hotspots: updated
    });
    setSelectedHotspotIdx(updated.length - 1);
  };

  const handleUpdateHotspot = (index: number, field: keyof SchematicHotspot, value: any) => {
    // Тільки функціональне оновлення: у межах одного обробника (напр. «додати
    // варіант» + автозаповнення парт-номера) два виклики читали один і той самий
    // застарілий стан і другий перетирав перший — варіант «не додавався».
    //
    // Регресія схеми 341 (2026-12-14): правка ОДНІЄЇ точки не повинна
    // змінювати інші точки. Однаковий номер - не тотожність точки:
    // вставлена копія навмисно зберігає той самий номер, і синхронізація
    // за номером переносила парт-номер, назву та варіанти на сусідні
    // точки («код переноситься сюди, наче я його вставив»). Тому зміну
    // застосовуємо ТІЛЬКИ до точки за index. Точки-копії редагуються
    // окремо, кожна зберігає свої номер, назву та варіанти.
    setEditingSchematic((prev) => {
      if (!prev) return prev;
      const updated = [...prev.hotspots];
      const target = updated[index];
      if (!target) return prev;
      const cloneValue = (v: any) =>
        field === 'variants' ? (v || []).map((item: any) => ({ ...item })) : v;
      updated[index] = { ...target, [field]: cloneValue(value) };
      return { ...prev, hotspots: updated };
    });
  };

  const handleDeleteHotspot = (index: number) => {
    setEditingSchematic((prev) => {
      if (!prev) return prev;
      const updated = prev.hotspots.filter((_, i) => i !== index);
      setSelectedHotspotIdx(updated.length > 0 ? Math.max(0, index - 1) : null);
      return { ...prev, hotspots: updated };
    });
  };

  /** Знімає фокус з полів і ставить його на полотно схеми. */
  const focusCanvas = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    imageContainerRef.current?.focus({ preventScroll: true });
  };

  /**
   * Місце схеми в каталозі, виведене з її ж товарів: беремо перший варіант,
   * привʼязаний до товару, і дивимось, у якій підкатегорії він лежить.
   */
  const schemePlacement = useMemo(() => {
    if (!editingSchematic) return null;
    for (const hotspot of editingSchematic.hotspots) {
      for (const variant of hotspot.variants || []) {
        if (!variant.product_id) continue;
        const product = catalogProducts.find((p) => p.id === variant.product_id);
        if (!product) continue;
        const placement = resolveProductPlacement(product);
        if (placement) return placement;
      }
    }
    return null;
  }, [editingSchematic, catalogProducts, subcategoryIndex]);

  // Шлях схеми (модель + розділ + підсистема) → товари точок цієї підсистеми.
  // Ними показуємо товари у виборі (зв'язка лише через product_id).
  useEffect(() => {
    const model = formCategory || editingSchematic?.model;
    const section = editingSchematic?.section;
    const subsystem = editingSchematic?.subsystem;
    if (!model || !subsystem) {
      setSchemeProductIds([]);
      return;
    }
    let cancelled = false;
    // Бекенд порівнює підсистему з назвою вузла за точним текстом (без регістру):
    // однина «...ПОРІГ» не збігається з каталожним «...ПОРОГИ» і кнопка «Вузол»
    // лишається disabled. Якщо перший запит порожній - повторюємо з чергуванням
    // закінчення ІГ/ИГИ в кінці назви (страховка від таких розбіжностей тексту).
    (async () => {
      try {
        const first = await api.getSubcategoryForSubsystem({ model, section, subsystem });
        if (cancelled) return;
        let ids = first.product_ids || [];
        if (ids.length === 0) {
          const trimmed = subsystem.trim();
          const variant = /ИГИ$/i.test(trimmed)
            ? trimmed.replace(/ИГИ$/i, 'ІГ')
            : /ІГ$/i.test(trimmed)
              ? trimmed.replace(/ІГ$/i, 'ИГИ')
              : null;
          if (variant && variant !== trimmed) {
            const second = await api.getSubcategoryForSubsystem({ model, section, subsystem: variant });
            if (!cancelled) ids = second.product_ids || [];
          }
        }
        if (!cancelled) setSchemeProductIds(ids);
      } catch {
        if (!cancelled) setSchemeProductIds([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formCategory, editingSchematic?.model, editingSchematic?.section, editingSchematic?.subsystem]);

  /** Обрана категорія схеми (з опцій, підтягнутих з каталогу) */
  const activeCategoryOption = modelOptions.find((o) => o.category === formCategory) || null;

  // Підсистеми обраного розділу (з каталогу)
  const catalogSubsystems =
    sectionOptions.find((o) => o.section === editingSchematic?.section)?.subsystems || [];

  // Підтягуємо розділи з каталогу для обраної моделі
  useEffect(() => {
    const option = modelOptions.find((o) => o.category === formCategory);
    if (!option?.category_id) {
      setSectionOptions([]);
      setSectionOptionsLoading(false);
      return;
    }
    const generation =
      categoryHasGenerations(option) || (option.flat_count || 0) > 0
        ? editingSchematic?.generation
        : undefined;
    setSectionOptionsLoading(true);
    api
      .getSchematicSectionOptions(option.category_id, generation)
      .then((options) => {
        setSectionOptions(options);
        setSectionOptionsLoading(false);
      })
      .catch(() => {
        setSectionOptions([]);
        setSectionOptionsLoading(false);
      });
  }, [formCategory, modelOptions, editingSchematic?.generation]);

  // Якщо збережене значення не з каталогу — показуємо ручне поле.
  // Порожній розділ — це «ще не обрано», лишаємо вибір зі списку каталогу.
  useEffect(() => {
    if (!editingSchematic || sectionOptions.length === 0) return;
    if (!editingSchematic.section) {
      setSectionMode('catalog');
      return;
    }
    if (!sectionOptions.some((o) => o.section === editingSchematic.section)) {
      setSectionMode('custom');
    }
  }, [sectionOptions, editingSchematic?.section]);

  // Автозбереження чернетки: якщо щось обірветься, робота не пропаде
  useEffect(() => {
    if (!editingSchematic) return;
    const key = draftKeyFor(editingSchematic.id);
    const serialized = JSON.stringify(editingSchematic);
    if (serialized === loadedSnapshot.current) return; // нічого не змінилось

    const timer = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify({ savedAt: new Date().toISOString(), schematic: editingSchematic }));
      } catch {
        /* переповнений localStorage — не критично */
      }
    }, 1200);

    return () => clearTimeout(timer);
  }, [editingSchematic]);

  const clearDraft = (id?: number) => {
    try {
      localStorage.removeItem(draftKeyFor(id));
    } catch {
      /* ignore */
    }
    setDraftToRestore(null);
  };

  /** Читає збережену чернетку й пропонує відновити, якщо вона відрізняється. */
  const offerDraftIfAny = (id: number | undefined, current: Schematic) => {
    try {
      const raw = localStorage.getItem(draftKeyFor(id));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed?.schematic) return;
      if (JSON.stringify(parsed.schematic) === JSON.stringify(current)) {
        localStorage.removeItem(draftKeyFor(id));
        return;
      }
      setDraftToRestore({ savedAt: parsed.savedAt, schematic: parsed.schematic });
    } catch {
      /* ignore */
    }
  };

  // ⌘C / Ctrl+C — скопіювати обрану точку, ⌘V / Ctrl+V — вставити копію.
  // У текстових полях не перехоплюємо, щоб не ламати звичайне копіювання тексту.
  useEffect(() => {
    const isEditableField = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (isEditableField(e.target)) return;
      if (!editingSchematic) return;

      const key = e.key.toLowerCase();

      if (key === 'c' && selectedHotspotIdx !== null) {
        e.preventDefault();
        handleCopyHotspot(selectedHotspotIdx);
        return;
      }

      if (key === 'v' && pointClipboard) {
        e.preventDefault();
        handlePasteHotspot();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingSchematic, selectedHotspotIdx, pointClipboard]);

  /**
   * Відкриває вибір товару з каталогу й одразу підставляє в пошук парт-номер
   * точки — щоб не шукати вручну й не спотикатись об дефіси.
   */
  const openProductPicker = (hotspotIdx: number, varIdx?: number) => {
    setVariantModalTarget(varIdx === undefined ? 'new' : { hotspotIdx, varIdx });
    setVariantModalStep('search');
    setProductSearchQuery(editingSchematic?.hotspots[hotspotIdx]?.part_number || '');
    setIsVariantModalOpen(true);
  };

  /** Копіює парт-номер у системний буфер обміну. */
  const copyPartNumber = async (value?: string) => {
    const text = (value || '').trim();
    if (!text) {
      setError('Парт-номер порожній — немає що копіювати');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setSuccessMsg(`Парт-номер ${text} скопійовано`);
    } catch {
      // Фолбек, якщо браузер заблокував Clipboard API
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      document.body.removeChild(helper);
      setSuccessMsg(`Парт-номер ${text} скопійовано`);
    }
  };

  // Перейшли на іншу точку — чернетка номера не має «переїхати» на неї
  useEffect(() => {
    setNumberDraft({});
  }, [selectedHotspotIdx]);

  useEffect(() => {
    if (flashVariantIdx === null) return;
    const el = variantsListRef.current?.querySelector(
      `[data-variant-idx="${flashVariantIdx}"]`
    );
    if (el && 'scrollIntoView' in el) {
      (el as HTMLElement).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    const timer = window.setTimeout(() => setFlashVariantIdx(null), 1800);
    return () => window.clearTimeout(timer);
  }, [flashVariantIdx]);

  /** Зміна порядку варіантів: порядок зберігається у variants_json і так само
   *  показується в магазині (перший варіант — основний). */
  const handleMoveVariant = (hotspotIdx: number, varIdx: number, direction: -1 | 1) => {
    if (!editingSchematic) return;
    const hotspot = editingSchematic.hotspots[hotspotIdx];
    if (!hotspot) return;
    const variants = [...(hotspot.variants || [])];
    const to = varIdx + direction;
    if (to < 0 || to >= variants.length) return;
    const [moved] = variants.splice(varIdx, 1);
    variants.splice(to, 0, moved);
    handleUpdateHotspot(hotspotIdx, 'variants', variants);
    setFlashVariantIdx(to);
  };

  /** Перетягування варіанту: кинули один рядок на інший — порядок оновився.
   *  Працює так само, як перетягування схем у списку, тільки всередині вузла. */
  const handleDropVariant = (hotspotIdx: number, fromIdx: number, toIdx: number) => {
    setDragVariantIdx(null);
    setDragVariantOverIdx(null);
    if (!editingSchematic || fromIdx === toIdx) return;
    const hotspot = editingSchematic.hotspots[hotspotIdx];
    if (!hotspot) return;
    const variants = [...(hotspot.variants || [])];
    if (fromIdx < 0 || fromIdx >= variants.length || toIdx < 0 || toIdx >= variants.length) return;
    const [moved] = variants.splice(fromIdx, 1);
    variants.splice(toIdx, 0, moved);
    handleUpdateHotspot(hotspotIdx, 'variants', variants);
    setFlashVariantIdx(toIdx);
  };

  const handleAddVariant = (hotspotIdx: number) => {
    if (!editingSchematic) return;
    const hotspot = editingSchematic.hotspots[hotspotIdx];
    const currentVariants = hotspot.variants || [];
    const newVar: HotspotVariant = {
      name: 'Аналог новый',
      type: 'analog',
      condition: 'new',
      priceUAH: 800,
      priceUSD: 20,
      inStock: true
    };
    handleUpdateHotspot(hotspotIdx, 'variants', [...currentVariants, newVar]);
  };

  const handleUpdateVariant = (
    hotspotIdx: number,
    varIdx: number,
    field: keyof HotspotVariant,
    value: any
  ) => {
    if (!editingSchematic) return;
    const hotspot = editingSchematic.hotspots[hotspotIdx];
    const updatedVariants = [...(hotspot.variants || [])];
    updatedVariants[varIdx] = {
      ...updatedVariants[varIdx],
      [field]: value
    };
    handleUpdateHotspot(hotspotIdx, 'variants', updatedVariants);
  };

  const handleDeleteVariant = (hotspotIdx: number, varIdx: number) => {
    if (!editingSchematic) return;
    const hotspot = editingSchematic.hotspots[hotspotIdx];
    const updatedVariants = (hotspot.variants || []).filter((_, i) => i !== varIdx);
    handleUpdateHotspot(hotspotIdx, 'variants', updatedVariants);
  };

  // Ручний розділ/підсистема схеми не лишаються вільним текстом:
  // знаходимо або створюємо реальний вузол каталогу під модель і
  // покоління схеми та повертаємо його id для subcategory_id.
    const ensureSchematicBindingForManualPath = async (
    sectionName: string,
    subsystemName: string,
    createMissing: boolean
  ): Promise<{ id: number; created: string[] } | null> => {
    const schematic = editingSchematic;
    if (!schematic) return null;
    const modelName = schematic.model.trim();
    if (!modelName || (!sectionName && !subsystemName)) return null;

    let models = schematicTreeModels;
    try {
      models = await api.getSchematicTree();
      setSchematicTreeModels(models);
    } catch {
      // Працюємо з уже завантаженим деревом схем.
    }
    const norm = (value: string) => value.trim().toLowerCase();
    const model =
      models.find((m) => norm(m.name) === norm(modelName)) ||
      models.find(
        (m) => norm(modelName).includes(norm(m.name)) || norm(m.name).includes(norm(modelName))
      ) ||
      null;
    if (!model) return null;

    const byParent = new Map<number | null, SchematicTreeNode[]>();
    for (const sub of model.nodes || []) {
      const key = sub.parent_id ?? null;
      const bucket = byParent.get(key) || [];
      bucket.push(sub);
      byParent.set(key, bucket);
    }

    const generationRaw = schematic.generation.trim();
    const generationKey = norm(generationRaw === 'Стандартна' ? 'Classic' : generationRaw);
    const roots = byParent.get(null) || [];
    const generationNode = generationKey
      ? roots.find(
          (node) =>
            isGenerationCode(node.code) &&
            (norm(node.name) === generationKey ||
              norm(node.name).startsWith(generationKey) ||
              generationKey.startsWith(norm(node.name)))
        ) || null
      : null;

    const created: string[] = [];
    const findOrCreate = async (
      parentId: number | null,
      name: string
    ): Promise<SchematicTreeNode | null> => {
      const siblings = byParent.get(parentId) || [];
      const found = siblings.find((s) => norm(s.name) === norm(name));
      if (found) return found;
      if (!createMissing) return null;
      const raw = await api.createSchematicNode(
        model.id,
        name,
        undefined,
        parentId ?? undefined
      );
      const node: SchematicTreeNode = {
        id: raw.id,
        name: raw.name,
        code: raw.code ?? undefined,
        image: raw.image ?? undefined,
        category_id: model.id,
        model_id: model.id,
        parent_id: raw.parent_id ?? parentId,
        sort_order: raw.sort_order ?? 0,
      };
      created.push(name);
      const bucket = byParent.get(parentId) || [];
      bucket.push(node);
      byParent.set(parentId, bucket);
      return node;
    };

    if (!sectionName) return null;
    const sectionNode = await findOrCreate(
      generationNode ? generationNode.id : null,
      sectionName
    );
    if (!sectionNode) return null;

    let resultId = sectionNode.id;
    if (subsystemName) {
      const subsystemNode = await findOrCreate(sectionNode.id, subsystemName);
      if (subsystemNode) resultId = subsystemNode.id;
    }
    if (created.length > 0) {
      try {
        setSchematicTreeModels(await api.getSchematicTree());
      } catch {
        // Дерево підтягне наступне завантаження сторінки.
      }
    }
    return { id: resultId, created };
  };

    const handleSave = async () => {
    if (!editingSchematic) return;
    if (!editingSchematic.title.trim()) {
      setError('Введіть назву вузла / схеми');
      return;
    }
    if (!editingSchematic.image_url) {
      setError('Завантажте зображення схеми');
      return;
    }
    // Порожня підсистема = кошик «Інше» на сайті. Якщо в розділу Є підрозділи
    // в каталозі — забороняємо зберігати без підсистеми: саме так схеми
    // «губились» в «Інше» після перенесення між розділами (розділ міняється,
    // підсистема скидається, про неї забувають). Якщо підрозділів немає
    // (КОЛЕСА/ДИНАМІКИ) — порожня підсистема нормальна.
    // Прив'язка за id сама задає місце схеми (хоч розділ із підрозділами) -
    // перевірка лише для схеми без прив'язки.
    if (
      formSubcategoryId == null &&
      editingSchematic.section &&
      catalogSubsystems.length > 0 &&
      !editingSchematic.subsystem.trim()
    ) {
      setError(
        `Оберіть підсистему: у розділі «${editingSchematic.section}» є підрозділи, а без підсистеми схема на сайті потрапить у безлике «Інше».`
      );
      return;
    }

    try {
      setSaving(true);
      setError(null);

      // Вільний текст розділу/підсистеми перетворюємо на реальний вузол
      // каталогу: інакше схема висітиме лише текстом без subcategory_id.
      let resolvedSubcategoryId = formSubcategoryId;
      let createdCatalogNames: string[] = [];
      const manualSectionName = editingSchematic.section.trim();
      const manualSubsystemName = editingSchematic.subsystem.trim();
      const subsystemIsManual =
        subsystemMode === 'custom' ||
        (manualSubsystemName !== '' && catalogSubsystems.length === 0);
      // Є прив'язка за id - вузол за назвами не шукаємо: однакові назви
      // перепривʼязали б схему до першого збігу.
      if (
        resolvedSubcategoryId == null &&
        manualSectionName &&
        (sectionMode === 'custom' || subsystemIsManual)
      ) {
        const binding = await ensureSchematicBindingForManualPath(
          manualSectionName,
          manualSubsystemName,
          true
        );
        if (binding) {
          resolvedSubcategoryId = binding.id;
          createdCatalogNames = binding.created;
          setFormSubcategoryId(binding.id);
        }
      }

      // Prepare payload with formatted variants_json
      const hotspotsPayload = editingSchematic.hotspots.map((h, i) => ({
        number: h.number || i + 1,
        x: h.x,
        y: h.y,
        part_number: h.part_number || '',
        name: h.name || `Деталь #${h.number}`,
        product_id: h.product_id || null,
        variants_json: JSON.stringify(h.variants || []),
        sort_order: h.sort_order ?? i + 1
      }));

      const payload = {
        title: editingSchematic.title,
        model: editingSchematic.model,
        generation: editingSchematic.generation,
        section: editingSchematic.section,
        subsystem: editingSchematic.subsystem,
        image_url: editingSchematic.image_url,
        schematic_node_id:
          resolvedSubcategoryId != null && resolvedSubcategoryId > 0
            ? resolvedSubcategoryId
            : null,
        schematic_model_id:
          resolvedSubcategoryId != null && resolvedSubcategoryId < 0
            ? -resolvedSubcategoryId
            : null,
        sort_order: editingSchematic.sort_order || 1,
        // Поворот полотна: 0/90/180/270 (-90 нормалізується в 270). Поле
        // аддитивне - старий бекенд без нього збереже схему як раніше.
        rotation_deg: normalizeRotationDeg(editingSchematic.rotation_deg),
        hotspots: hotspotsPayload
      };

      const createdNote =
        createdCatalogNames.length > 0
          ? ` Створено вузли дерева схем: ${createdCatalogNames.join(', ')}.`
          : '';
      if (isNew) {
        await api.createSchematic(payload);
        setSuccessMsg(`Схему успішно створено.${createdNote}`);
      } else {
        await api.updateSchematic(editingSchematic.id, payload);
        setSuccessMsg(`Схему оновлено.${createdNote}`);
      }

      // Успішно збережено — чернетка більше не потрібна
      clearDraft(editingSchematic.id);
      loadedSnapshot.current = '';
      closeEditor();
      loadSchematics();
    } catch (err: any) {
      setError(err.message || 'Помилка збереження схеми');
    } finally {
      setSaving(false);
    }
  };

  const getFullImageUrl = (url: string) => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  };

  // RENDER: LIST VIEW
  if (!editingSchematic) {
    return (
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black font-montserrat text-gray-900 uppercase tracking-wide flex items-center gap-2">
              <Layers className="text-red-600" size={28} />
              Схеми запчастин (EPC)
            </h1>
            <p className="text-gray-500 font-manrope text-sm mt-1">
              Керування інтерактивними схемами вузлів Tesla з розстановкою точок деталей
            </p>
            <a
              href="#/categories"
              className="inline-block text-sm font-manrope font-semibold text-blue-700 hover:underline mt-1"
            >
              Категорії та підкатегорії каталогу
            </a>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 shrink-0">
            {!TREE_FROM_CATALOG && (
            <button
              onClick={() => setShowModelForm((v) => !v)}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-gray-900 hover:bg-gray-700 text-white rounded-xl font-montserrat font-bold text-sm transition-colors shadow-sm"
            >
              <Plus size={18} />
              Створити нову категорію для схем
            </button>
            )}
            <button
              onClick={handleCreateNew}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl font-montserrat font-bold text-sm transition-colors shadow-sm"
            >
              <Plus size={18} />
              Додати схему
            </button>
          </div>
        </div>

        {showModelForm && (
          <div className="bg-white rounded-2xl border border-gray-200 p-4 font-manrope flex items-center gap-2 flex-wrap">
            <input
              autoFocus
              value={newModelName}
              onChange={(e) => setNewModelName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateSchematicModel();
                if (e.key === 'Escape') setShowModelForm(false);
              }}
              placeholder="Назва нової категорії для схем, напр. Model Q"
              className="flex-1 min-w-[200px] px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <label
              className={`px-3 py-1.5 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 ${
                treeBusyId !== null ? 'pointer-events-none opacity-40' : 'cursor-pointer'
              }`}
            >
              <input
                type="file"
                accept="image/*"
                className="hidden"
                disabled={treeBusyId !== null}
                onChange={(e) => {
                  setNewModelPhoto(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />
              {newModelPhoto ? newModelPhoto.name : 'Фото моделі (необовʼязково)'}
            </label>
            <button
              onClick={() => void handleCreateSchematicModel()}
              disabled={!newModelName.trim() || treeBusyId !== null}
              className="px-3 py-1.5 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
            >
              Створити модель
            </button>
            <button
              onClick={() => setShowModelForm(false)}
              className="px-3 py-1.5 text-sm rounded-lg text-gray-600 hover:bg-gray-100"
            >
              Скасувати
            </button>
          </div>
        )}

        {/* Notifications */}
        {error && (
          <div className="p-4 bg-red-50 border border-red-200 rounded-xl flex items-center gap-3 text-red-700 text-sm font-manrope">
            <AlertCircle size={20} className="shrink-0 text-red-600" />
            <span>{error}</span>
            <button onClick={() => setError(null)} className="ml-auto text-xs underline">Закрити</button>
          </div>
        )}
        {successMsg && (
          <div className="p-4 bg-green-50 border border-green-200 rounded-xl flex items-center gap-3 text-green-700 text-sm font-manrope">
            <CheckCircle2 size={20} className="shrink-0 text-green-600" />
            <span>{successMsg}</span>
            <button onClick={() => setSuccessMsg(null)} className="ml-auto text-xs underline">Закрити</button>
          </div>
        )}
        {optionsError && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-3 text-amber-800 text-sm font-manrope">
            <AlertCircle size={20} className="shrink-0 text-amber-600" />
            <span>
              Не вдалося завантажити моделі з категорій: {optionsError}. Створення схеми
              недоступне, поки каталог недоступний.
            </span>
            <button onClick={() => loadModelOptions()} className="ml-auto text-xs underline">Повторити</button>
          </div>
        )}

        {orphanSchematics.length > 0 && (
          <div
            data-testid="epc-orphan-warnings"
            className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-sm font-manrope"
          >
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle size={18} className="shrink-0 text-amber-600" />
              <span>
                Увага: схеми без прив’язки до каталогу - {orphanSchematics.length}. Вони не
                потрапляють у потрібний розділ каталогу, доки їх не прив’язати або не
                перемістити в інший вузол.
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {orphanSchematics.map((o) => {
                const hasLostPath =
                  !(o as any).schematic_node_id &&
                  !(o as any).schematic_model_id &&
                  !(o as any).subcategory_id;
                return (
                  <span key={o.id} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      data-testid={`epc-orphan-${o.id}`}
                      onClick={() => void handleEdit(o.id)}
                      className="text-left text-amber-800 hover:text-amber-600 underline-offset-2 hover:underline"
                      title="Відкрити схему"
                    >
                      {o.title || `Схема #${o.id}`}
                      <span className="text-amber-600">
                        {' '}
                        - {hasLostPath ? 'не має шляху до каталогу' : 'без прив’язки до каталогу'}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid={`epc-orphan-delete-${o.id}`}
                      onClick={() => void handleDelete(o.id)}
                      className="p-1 text-amber-500 hover:text-red-600 rounded hover:bg-red-50 transition-colors"
                      title="Видалити схему"
                      aria-label={`Видалити схему ${o.title || `#${o.id}`}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {moveTargetSchematic && (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => {
              if (!moveBusy) setMoveTargetSchematic(null);
            }}
          >
            <div
              className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 font-manrope max-h-[85vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-montserrat font-bold text-gray-900 mb-1">
                Перемістити схему
              </h3>
              <p className="text-sm text-gray-600 mb-3 break-words">
                «{moveTargetSchematic.title || `Схема #${moveTargetSchematic.id}`}» поточний шлях:{' '}
                {[
                  moveTargetSchematic.model,
                  moveTargetSchematic.generation,
                  moveTargetSchematic.section,
                  moveTargetSchematic.subsystem,
                ]
                  .filter(Boolean)
                  .join(' › ') || 'не задано'}
              </p>
              <input
                data-testid="epc-move-search"
                value={moveQuery}
                onChange={(e) => setMoveQuery(e.target.value)}
                placeholder="Пошук вузла за назвою або кодом (напр. 1997-2001)"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 mb-3"
              />
              <div className="overflow-y-auto flex-1 min-h-0 space-y-1 pr-1">
                {moveTargetOptions
                  .filter((o) =>
                    moveQuery.trim()
                      ? o.label.toLowerCase().includes(moveQuery.trim().toLowerCase())
                      : true
                  )
                  .map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      data-testid={`epc-move-target-${o.id}`}
                      onClick={() => setMoveSelectedNodeId(o.id)}
                      className={`w-full text-left px-3 py-2 rounded-lg text-sm break-words ${
                        moveSelectedNodeId === o.id
                          ? 'bg-red-50 text-red-700 font-semibold'
                          : 'hover:bg-gray-50 text-gray-800'
                      }`}
                      style={{ paddingLeft: `${12 + o.depth * 16}px` }}
                    >
                      {o.label}
                    </button>
                  ))}
                {moveTargetOptions.filter((o) =>
                  moveQuery.trim()
                    ? o.label.toLowerCase().includes(moveQuery.trim().toLowerCase())
                    : true
                ).length === 0 && (
                  <p className="text-sm text-gray-500 py-4 text-center">
                    Вузлів за цим запитом не знайдено
                  </p>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 mt-4">
                <button
                  type="button"
                  disabled={moveBusy}
                  onClick={() => {
                    setMoveWarn(null);
                    setMoveTargetSchematic(null);
                  }}
                  className="px-3 py-2 text-sm text-gray-600 hover:underline disabled:opacity-40"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  data-testid="epc-move-confirm"
                  disabled={moveSelectedNodeId == null || moveBusy}
                  onClick={() => void handleConfirmMoveSchematic()}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-500 disabled:opacity-40 disabled:pointer-events-none"
                >
                  {moveBusy ? 'Переміщуємо...' : 'Перемістити'}
                </button>
              </div>
            </div>
          </div>
        )}

        {moveWarn && (
          <div
            data-testid="epc-move-generation-warn"
            className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4"
          >
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 font-manrope">
              <h3 className="font-montserrat font-bold text-gray-900 text-lg mb-2">
                Схема переїжджає в інше покоління
              </h3>
              <p className="text-sm text-gray-700 break-words">
                Схема «{moveWarn.title}» з роками {moveWarn.yearsLabel} переїжджає в покоління «
                {moveWarn.generationLabel}» ({moveWarn.targetLabel}). Назва не зміниться, на
                сайті схема покажеться в новому поколінні.
              </p>
              <div className="flex items-center justify-end gap-2 mt-4">
                <button
                  type="button"
                  data-testid="epc-move-warn-cancel"
                  onClick={() => setMoveWarn(null)}
                  className="px-3 py-2 text-sm text-gray-600 hover:underline"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  data-testid="epc-move-warn-confirm"
                  onClick={() => void handleConfirmMoveSchematic(true)}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-500"
                >
                  Все одно перемістити
                </button>
              </div>
            </div>
          </div>
        )}

        {reparentNode && (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => {
              if (!reparentBusy) setReparentNode(null);
            }}
          >
            <div
              className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 font-manrope max-h-[85vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-montserrat font-bold text-gray-900 mb-1">
                Перемістити розділ
              </h3>
              <p className="text-sm text-gray-600 mb-3 break-words">
                «{reparentNode.name}» поточний батьківський розділ:{' '}
                {reparentOptions.find((o) => o.isCurrent)?.label ||
                  (reparentIsCrossModel
                    ? `модель «${reparentSourceModel?.name || ''}»`
                    : 'не задано')}
              </p>
              <div className="mb-3">
                <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                  Цільова модель
                </label>
                <div className="flex flex-wrap gap-1.5" data-testid="epc-reparent-model-switcher">
                  {reparentPickerModels.map((pickerModel) => {
                    const isActivePickerModel =
                      (reparentTargetModel?.id ?? reparentSourceModelId) === pickerModel.id;
                    return (
                      <button
                        key={pickerModel.id}
                        type="button"
                        data-testid={`epc-reparent-model-${pickerModel.id}`}
                        aria-pressed={isActivePickerModel}
                        disabled={reparentBusy}
                        onClick={() => handleReparentTargetModelChange(pickerModel.id)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors disabled:opacity-40 ${
                          isActivePickerModel
                            ? 'bg-red-600 text-white'
                            : 'bg-gray-100 text-gray-800 hover:bg-gray-200'
                        }`}
                      >
                        {pickerModel.name}
                      </button>
                    );
                  })}
                </div>
                {reparentIsGenerationNode && (
                  <p className="text-xs text-gray-600 mt-2">
                    Це покоління: його можна переміщувати лише в межах своєї моделі.
                  </p>
                )}
              </div>
              {reparentIsCrossModel && reparentTargetModel && (
                <div
                  className="mb-3 p-3 rounded-lg bg-amber-50 border border-amber-200"
                  data-testid="epc-reparent-cross-warn"
                >
                  <p className="text-sm text-amber-900 break-words">
                    Розділ переїде в «{reparentTargetModel.name}». Пов'язані схеми буде відв'язано
                    від каталогу «{reparentSourceModel?.name || ''}» - вони з'являться в
                    попередженнях для переприв'язки.
                  </p>
                  {reparentSubtreeSchematicCount > 0 && (
                    <p className="text-sm text-amber-900 mt-1">
                      Прив'язаних схем у піддереві розділу: {reparentSubtreeSchematicCount}
                    </p>
                  )}
                  <label className="flex items-start gap-2 mt-2 text-sm text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="epc-reparent-cross-ack"
                      checked={reparentCrossAck}
                      disabled={reparentBusy}
                      onChange={(e) => setReparentCrossAck(e.target.checked)}
                      className="mt-0.5 rounded text-red-600 focus:ring-red-500 shrink-0"
                    />
                    <span>Підтверджую кросс-модельне переміщення розділу</span>
                  </label>
                </div>
              )}
              {reparentError && (
                <div className="mb-3 p-2.5 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200">
                  {reparentError}
                </div>
              )}
              <input
                data-testid="epc-reparent-search"
                value={reparentQuery}
                onChange={(e) => setReparentQuery(e.target.value)}
                placeholder="Пошук розділу за назвою або кодом (напр. 1997-2001)"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 mb-3"
              />
              <div className="overflow-y-auto flex-1 min-h-0 space-y-1 pr-1">
                {reparentOptions
                  .filter((o) =>
                    reparentQuery.trim()
                      ? o.label.toLowerCase().includes(reparentQuery.trim().toLowerCase())
                      : true
                  )
                  .map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      data-testid={`epc-reparent-target-${o.id}`}
                      onClick={() => setReparentSelectedParentId(o.id)}
                      className={`w-full text-left px-3 py-2 rounded-lg text-sm break-words ${
                        reparentSelectedParentId === o.id
                          ? 'bg-red-50 text-red-700 font-semibold'
                          : 'hover:bg-gray-50 text-gray-800'
                      }`}
                      style={{ paddingLeft: `${12 + o.depth * 16}px` }}
                    >
                      {o.label}
                      {o.isCurrent ? (
                        <span className="text-gray-500 font-normal"> - поточний батьківський розділ</span>
                      ) : null}
                    </button>
                  ))}
                {reparentOptions.filter((o) =>
                  reparentQuery.trim()
                    ? o.label.toLowerCase().includes(reparentQuery.trim().toLowerCase())
                    : true
                ).length === 0 && (
                  <p className="text-sm text-gray-500 py-4 text-center">
                    Розділів за цим запитом не знайдено
                  </p>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 mt-4">
                <button
                  type="button"
                  disabled={reparentBusy}
                  onClick={() => setReparentNode(null)}
                  className="px-3 py-2 text-sm text-gray-600 hover:underline disabled:opacity-40"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  data-testid="epc-reparent-confirm"
                  disabled={
                    reparentBusy ||
                    reparentSelectedParentId == null ||
                    (!reparentIsCrossModel &&
                      reparentSelectedParentId === (reparentNode.parent_id ?? -1)) ||
                    (reparentIsCrossModel && !reparentCrossAck)
                  }
                  onClick={() => void handleConfirmReparent()}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-500 disabled:opacity-40 disabled:pointer-events-none"
                >
                  {reparentBusy ? 'Переміщуємо...' : 'Перемістити'}
                </button>
              </div>
            </div>
          </div>
        )}

        {editingModel && (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setEditingModel(null)}
          >
            <div
              className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 font-manrope"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-montserrat font-bold text-gray-900 mb-4">
                Редагування моделі схем
              </h3>
              {modelFormError && (
                <div className="mb-3 p-2.5 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200">
                  {modelFormError}
                </div>
              )}
              <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                Назва моделі
              </label>
              <input
                autoFocus
                value={modelFormName}
                onChange={(e) => setModelFormName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 mb-4"
              />
              <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                Фото моделі
              </label>
              <div className="flex items-center gap-3 mb-5">
                {modelFormPreview || editingModel.image ? (
                  <img
                    src={modelFormPreview || editingModel.image}
                    alt=""
                    className="w-20 h-20 rounded-xl object-cover border border-gray-200"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-xl bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-400">
                    <ImagePlus size={24} />
                  </div>
                )}
                <label className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] || null;
                      setModelFormPhoto(picked);
                      setModelFormPreview(picked ? URL.createObjectURL(picked) : null);
                      e.target.value = '';
                    }}
                  />
                  {modelFormPhoto ? modelFormPhoto.name : 'Завантажити фото'}
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingModel(null)}
                  className="px-4 py-2 text-sm rounded-lg text-gray-600 hover:bg-gray-100"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveModelEditor()}
                  disabled={modelSaving || !modelFormName.trim()}
                  className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  Зберегти
                </button>
              </div>
            </div>
          </div>
        )}

        {editingNode && (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setEditingNode(null)}
          >
            <div
              className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 font-manrope"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-montserrat font-bold text-gray-900 mb-4">
                Редагування розділу
              </h3>
              {nodeFormError && (
                <div className="mb-3 p-2.5 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200">
                  {nodeFormError}
                </div>
              )}
              <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                Назва розділу
              </label>
              <input
                autoFocus
                value={nodeFormName}
                onChange={(e) => setNodeFormName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 mb-4"
              />
              <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                Код
              </label>
              <input
                value={nodeFormCode}
                onChange={(e) => setNodeFormCode(e.target.value)}
                placeholder="необовʼязково"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {editingNode.parent_id == null && (
                <p className="text-xs text-gray-500 mt-1 mb-4">
                  Для покоління код має починатися з років і діапазону, напр.
                  «2027-2030» або «2027...» - інакше вузол не буде поколінням.
                </p>
              )}
              {editingNode.parent_id != null && <div className="mb-4" />}
              <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                Фото розділу
              </label>
              <div className="flex items-center gap-3 mb-5">
                {nodeFormPreview || editingNode.image ? (
                  <img
                    src={nodeFormPreview || editingNode.image}
                    alt=""
                    className="w-20 h-20 rounded-xl object-cover border border-gray-200"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-xl bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-400">
                    <ImagePlus size={24} />
                  </div>
                )}
                <label className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] || null;
                      setNodeFormPhoto(picked);
                      setNodeFormPreview(picked ? URL.createObjectURL(picked) : null);
                      e.target.value = '';
                    }}
                  />
                  {nodeFormPhoto ? nodeFormPhoto.name : 'Завантажити фото'}
                </label>
              </div>
              <div className="mb-5">
                <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
                  Розміщення фото
                </label>
                <select
                  value={nodeFormPlacement}
                  onChange={(e) => setNodeFormPlacement(e.target.value as PhotoPlacement)}
                  className="w-full min-h-[44px] px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-manrope focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="left">Зліва від назви</option>
                  <option value="right">Справа від назви</option>
                  <option value="top">Над рядком вузла</option>
                  <option value="bottom">Під рядком вузла</option>
                  <option value="photo">Великий фотоблок над рядком</option>
                  <option value="none">Без фото</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingNode(null)}
                  className="px-4 py-2 text-sm rounded-lg text-gray-600 hover:bg-gray-100"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveNodeEditor()}
                  disabled={nodeSaving || !nodeFormName.trim()}
                  className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  Зберегти
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Компактний пошук у заголовку списку - під панеллю дерева, не над нею */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <span className="text-sm font-bold font-montserrat text-gray-700">
            {showModelLanding ? 'Моделі схем' : 'Схеми'}
          </span>
          <div className="relative w-full sm:w-64">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              data-testid="epc-schematic-search"
              placeholder="Пошук схем..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full min-h-[44px] pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:outline-none focus:ring-2 focus:ring-red-500"
            />
          </div>
        </div>

        {showModelsLandingRows && (
          <div className="space-y-4" data-testid="epc-models-landing">
            <div className="flex items-start gap-2 p-3 bg-blue-50/70 border border-blue-100 rounded-lg text-xs text-blue-900 font-manrope">
              {TREE_FROM_CATALOG ? <Info size={16} className="shrink-0 mt-0.5 text-blue-500" /> : <GripVertical size={16} className="shrink-0 mt-0.5 text-blue-500" />}
              {TREE_FROM_CATALOG ? (
                <span>
                  Моделі, покоління й розділи та їх порядок беруться з розділу <strong>«Категорії»</strong>.
                  Клік по назві обирає модель, шеврон розкриває її дерево схем.
                </span>
              ) : (
                <span>
                  Порядок моделей змінюється <strong>перетягуванням рядка</strong> (або
                  стрілками ↑↓). Клік по назві обирає модель, шеврон розкриває її дерево схем.
                </span>
              )}
            </div>
            {modelOptions.map((o, idx) => (
              <div
                key={o.category}
                data-testid="epc-model-row"
                draggable={!TREE_FROM_CATALOG && modelRowBusyId !== o.category_id}
                onDragStart={(e) => {
                  setDragModelId(o.category_id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(o.category_id));
                }}
                onDragOver={(e) => {
                  if (!dragModelId || dragModelId === o.category_id) return;
                  e.preventDefault();
                  setDragModelOverId(o.category_id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropModelOnLanding(o);
                }}
                onDragEnd={() => {
                  setDragModelId(null);
                  setDragModelOverId(null);
                }}
                className={`bg-white rounded-lg shadow-sm border overflow-hidden transition-all ${
                  dragModelOverId === o.category_id
                    ? 'border-tesla-red ring-2 ring-tesla-red/25'
                    : 'border-gray-200'
                } ${dragModelId === o.category_id ? 'opacity-50' : ''}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-4 bg-gray-50 border-b border-gray-100">
                  <div
                    role="button"
                    tabIndex={0}
                    className="flex items-center gap-4 cursor-pointer flex-1 min-w-0"
                    onClick={() => selectModelFromLanding(o)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectModelFromLanding(o);
                      }
                    }}
                  >
                    {!TREE_FROM_CATALOG && (
                      <span
                        className="text-gray-300 hover:text-tesla-red cursor-grab active:cursor-grabbing transition-colors"
                        title="Перетягніть, щоб змінити порядок"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <GripVertical size={18} />
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid="epc-model-chevron"
                      aria-label={
                        expandedModelName === o.category
                          ? 'Згорнути модель'
                          : 'Розкрити модель'
                      }
                      aria-expanded={expandedModelName === o.category}
                      title={
                        expandedModelName === o.category
                          ? 'Згорнути модель'
                          : 'Розкрити модель'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        openModelFromLanding(o);
                      }}
                      className="shrink-0 p-1 -m-1 text-gray-500 hover:text-tesla-red"
                    >
                      {expandedModelName === o.category ? (
                        <ChevronDown size={20} />
                      ) : (
                        <ChevronRight size={20} />
                      )}
                    </button>
                    {o.image ? (
                      <img
                        src={o.image}
                        alt=""
                        className="h-8 w-auto max-w-[6rem] rounded object-contain bg-gray-50"
                      />
                    ) : (
                      <Folder size={16} className="text-gray-400" />
                    )}
                    <span className="font-semibold text-lg">{o.category}</span>
                    <span className="text-xs text-gray-500 bg-gray-200 px-2 py-1 rounded-full">
                      {modelStructureLabel(o)}
                    </span>
                    <span className="text-xs text-gray-500 bg-gray-200 px-2 py-1 rounded-full">
                      ({o.schematics_count || 0} схем всього)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pr-4">
                    {!TREE_FROM_CATALOG && (
                    <div className="flex flex-col items-center mr-2">
                      <button
                        type="button"
                        title="Вгору"
                        aria-label="Вгору"
                        onClick={() => moveModelInLanding(o, -1)}
                        disabled={idx === 0 || modelRowBusyId === o.category_id}
                        className={`p-0.5 ${idx === 0 ? 'text-gray-100' : 'text-gray-400 hover:text-tesla-red'}`}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        title="Вниз"
                        aria-label="Вниз"
                        onClick={() => moveModelInLanding(o, 1)}
                        disabled={idx === modelOptions.length - 1 || modelRowBusyId === o.category_id}
                        className={`p-0.5 ${idx === modelOptions.length - 1 ? 'text-gray-100' : 'text-gray-400 hover:text-tesla-red'}`}
                      >
                        <ArrowDown size={14} />
                      </button>
                    </div>
                    )}
                    {!TREE_FROM_CATALOG && (
                    <button
                      type="button"
                      title="Створити розділ верхнього рівня"
                      aria-label="Створити розділ верхнього рівня"
                      data-testid={`epc-model-create-top-section-${o.category_id}`}
                      onClick={() => handleCreateTopLevelSection(o)}
                      className={`px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 shrink-0 ${
                        expandedModelName === o.category && creatingUnder === null
                          ? 'text-gray-800 bg-gray-200 hover:bg-gray-300'
                          : 'text-gray-700 bg-gray-100 hover:bg-gray-200'
                      }`}
                    >
                      <Plus size={14} />
                      <span className="hidden sm:inline">Створити розділ</span>
                      <span className="sm:hidden">Розділ</span>
                    </button>
                    )}
                    <button
                      type="button"
                      title="Додати схему саме в цю модель"
                      data-testid={`epc-model-add-schematic-${o.category_id}`}
                      onClick={() => handleCreateInModel(o)}
                      className="px-2 py-1 rounded-lg text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 flex items-center gap-1 shrink-0"
                    >
                      <ImagePlus size={14} />
                      Додати схему
                    </button>
                    {!TREE_FROM_CATALOG && (<>
                    <button
                      type="button"
                      title="Редагувати модель"
                      aria-label="Редагувати модель"
                      onClick={() => openModelEditorByName(o.category)}
                      className="text-gray-400 hover:text-blue-500 p-2 rounded transition"
                    >
                      <Edit2 size={18} />
                    </button>
                    <button
                      type="button"
                      title="Видалити модель"
                      aria-label="Видалити модель"
                      onClick={() => void handleDeleteLandingModel(o)}
                      disabled={modelRowBusyId === o.category_id}
                      className="text-gray-400 hover:text-red-600 p-2 rounded transition disabled:opacity-40"
                    >
                      <Trash2 size={18} />
                    </button>
                    </>)}
                  </div>
                </div>
                {expandedModelName === o.category && activeSchematicModel && (
                  <div className="px-4 pb-4 bg-white">

          <div
            className="bg-white rounded-2xl border border-gray-200 p-4 sm:p-5 font-manrope"
            data-testid="epc-category-tree"
          >
            {showCategoryTree && (
              <div>
                {(treeByParent.get(null) || []).map((root) =>
                  renderTreeNode(root, treeByParent.get(null) || [], 0)
                )}
                {(treeByParent.get(null) || []).length === 0 && creatingUnder !== null && (
                  <p className="text-sm text-gray-500 py-2">
                    {TREE_FROM_CATALOG ? (
                      <>
                        Розділів, поколінь і підсистем тут ще немає - вони беруться з
                        «Категорій». Або натисніть «Додати схему», щоб схема була
                        прив’язана до самої моделі.
                      </>
                    ) : (
                      <>
                        Розділів, поколінь і підсистем тут ще немає - створіть перший кнопкою
                        «+ Створити розділ» у шапці моделі або натисніть «Додати схему», щоб
                        схема була прив’язана до самої моделі.
                      </>
                    )}
                  </p>
                )}
                {creatingUnder === null && renderTreeCreateRow(null, 0)}
              </div>
            )}
          </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Схеми не показуємо, поки не дійшли до розділу/підсистеми */}
        {!filterModel && !filterOrphans ? (
          <div className="py-8 text-center bg-white rounded-2xl border border-dashed border-gray-300">
            <Layers size={32} className="mx-auto text-gray-300 mb-2" />
            <h3 className="font-montserrat font-bold text-gray-700">Оберіть модель</h3>
            <p className="text-gray-400 font-manrope text-sm mt-1 max-w-md mx-auto">
              Схеми показуються після вибору моделі, розділу та підсистеми — так порядок
              змінюється лише в межах одного вузла, а не серед усіх схем.
            </p>
          </div>
        ) : !filterSection && !isAllSchemes && !filterOrphans && !searchQuery && !isSelectedGenerationRoot && needsGeneration && !filterGeneration ? (
          <div className="py-8 text-center bg-white rounded-2xl border border-dashed border-gray-300">
            <Layers size={32} className="mx-auto text-gray-300 mb-2" />
            <h3 className="font-montserrat font-bold text-gray-700">
              {needsGeneration && !filterGeneration
                ? 'Оберіть покоління в панелі структури'
                : filterSections.length > 0
                  ? 'Оберіть розділ в панелі структури'
                  : 'Для цієї моделі схем ще немає'}
            </h3>
            <p className="text-gray-400 font-manrope text-sm mt-1 max-w-md mx-auto">
              {needsGeneration && !filterGeneration
                ? 'Клацніть покоління в панелі структури - і покажемо розділи цього покоління.'
                : filterSections.length > 0
                  ? 'Клацніть розділ у панелі структури - і побачите схеми цього вузла.'
                  : 'Додайте першу схему для цієї моделі.'}
            </p>
          </div>
        ) : needsSubsystemPick ? (
          <div className="py-8 text-center bg-white rounded-2xl border border-dashed border-gray-300">
            <Layers size={32} className="mx-auto text-gray-300 mb-2" />
            <h3 className="font-montserrat font-bold text-gray-700">Оберіть підсистему</h3>
            <p className="text-gray-400 font-manrope text-sm mt-1 max-w-md mx-auto">
              Покажемо схеми лише цього вузла. Або відкрийте всі схеми розділу.
            </p>
            <button
              onClick={() => setShowAllOfSection(true)}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-montserrat font-bold cursor-pointer"
            >
              Показати всі схеми розділу
            </button>
          </div>
        ) : (
          <>
        {filterModel && !filterOrphans && (
          <p className="text-xs text-gray-500 font-manrope">
            {filterGeneration ? `${filterGeneration} · ` : ''}
            {`${schematics.length} шт.`}
          </p>
        )}

        {/* Підказка: порядок схем змінюється перетягуванням або стрілками */}
        {!loading && !showModelLanding && schematics.length > 1 && (
          <div className="flex items-start gap-2 p-3 bg-blue-50/70 border border-blue-100 rounded-lg text-xs text-blue-900 font-manrope">
            <GripVertical size={16} className="shrink-0 mt-0.5 text-blue-500" />
            <span>
              Порядок схем змінюється <strong>перетягуванням картки</strong> або стрілками ↑↓.
              Він одразу застосовується в магазині — на сторінці схем і в блоці
              «Схема цього вузла» в каталозі.
            </span>
          </div>
        )}

        {isSelectedGenerationRoot && selectedTreeNodeId != null && !searchQuery && !filterOrphans && (
          <div
            data-testid="epc-generation-root-content"
            className="p-4 bg-white rounded-2xl border border-gray-200 font-manrope"
          >
            <h3 className="font-montserrat font-bold text-gray-800 mb-1">
              Покоління «{selectedTreeNodeEntry?.name}»
            </h3>
            {!loading && schematics.length === 0 && (
              <p className="text-sm text-gray-500 mb-3">
                У цьому поколінні ще немає схем. Оберіть розділ нижче або в панелі структури.
              </p>
            )}
            {!loading && schematics.length > 0 && (
              <p className="text-sm text-gray-500 mb-3">
                Схеми всього покоління показані нижче: {schematics.length} шт. у піддереві
                обраного вузла. Оберіть розділ чи підсистему, щоб звузити список.
              </p>
            )}
            {(treeByParent.get(selectedTreeNodeId) || []).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {(treeByParent.get(selectedTreeNodeId) || []).map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    data-testid="epc-generation-section-link"
                    onClick={() => {
                      clearReparentHighlight();
                      setSelectedTreeNodeId(child.id);
                      setFilterGeneration(deriveGenerationForTreeNode(child.id));
                      setFilterSection(child.name);
                      setFilterSubsystem('');
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm text-gray-700 hover:border-red-400 hover:text-red-600"
                  >
                    {child.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {isModelScopePanel && !isSelectedGenerationRoot && (
          <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-xl font-manrope">
            <p className="text-sm text-gray-700">
              Усі схеми моделі «{filterModel}»: {' '}
              {schematics.length} шт. у дереві. Клацніть розділ або підсистему в панелі
              структури, щоб звузити список.
            </p>
          </div>
        )}

        {/* Grid of Schematics */}
        {showModelLanding ? null : loading ? (
          <div className="py-10 text-center text-gray-400 font-manrope">
            Завантаження схем...
          </div>
        ) : schematics.length === 0 ? (
          searchQuery.trim() && activeFilterLabels.length > 0 ? (
            <div
              data-testid="epc-search-filter-zero"
              className="p-4 bg-amber-50 rounded-2xl border border-amber-200 font-manrope"
            >
              <h3 className="font-montserrat font-bold text-amber-900 text-lg">
                0 за активним фільтром
              </h3>
              <p className="text-amber-800 text-sm mt-1">
                За запитом «{searchQuery.trim()}» нічого не знайдено за активними фільтрами:{' '}
                {activeFilterLabels.join(', ')}. Скиньте фільтри, щоб шукати по всіх схемах.
              </p>
              <button
                type="button"
                data-testid="epc-search-filter-reset"
                onClick={resetListFiltersKeepingSearch}
                className="mt-3 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-montserrat font-bold"
              >
                <RotateCcw size={16} /> Скинути фільтри
              </button>
            </div>
          ) : (
          <div className="py-8 text-center bg-white rounded-2xl border border-dashed border-gray-300">
            <Layers size={32} className="mx-auto text-gray-300 mb-2" />
            <h3 className="font-montserrat font-bold text-gray-700 text-lg">Схем не знайдено</h3>
            <p className="text-gray-400 font-manrope text-sm mt-1 max-w-md mx-auto">
              Створіть першу інтерактивну схему із точками та прив’язкою до деталей
            </p>
            <button
              onClick={handleCreateNew}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-montserrat font-bold"
            >
              <Plus size={16} /> Додати першу схему
            </button>
          </div>
          )
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6 items-start content-start auto-rows-min">
            {schematics.map((s, idx) => (
              <div
                key={s.id}
                draggable
                onClick={(e) => {
                  // Клік по самій схемі (картці) відкриває редактор - так само,
                  // як кнопка «Редагувати точки». Кнопки всередині не чіпаємо,
                  // і клік одразу після перетягування не вважаємо відкриттям.
                  if ((e.target as HTMLElement).closest('button')) return;
                  if (performance.now() - schemeDragEndedAt.current < 400) return;
                  void handleEdit(s.id);
                }}
                onDragStart={(e) => {
                  setDragSchemeId(s.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(s.id));
                }}
                onDragOver={(e) => {
                  if (dragSchemeId === null || dragSchemeId === s.id) return;
                  e.preventDefault();
                  setDragSchemeOverId(s.id);
                }}
                onDragLeave={() => setDragSchemeOverId((prev) => (prev === s.id ? null : prev))}
                onDrop={(e) => {
                  e.preventDefault();
                  dropSchematicOn(s.id);
                }}
                onDragEnd={() => {
                  schemeDragEndedAt.current = performance.now();
                  setDragSchemeId(null);
                  setDragSchemeOverId(null);
                }}
                className={`bg-white rounded-2xl border overflow-hidden transition-all flex flex-col cursor-pointer ${
                  dragSchemeOverId === s.id
                    ? 'border-red-500 ring-2 ring-red-200 shadow-md'
                    : 'border-gray-200 shadow-sm hover:shadow-md'
                } ${dragSchemeId === s.id ? 'opacity-50' : ''}`}
              >
                <div className="relative h-48 bg-gray-50 border-b border-gray-100 flex items-center justify-center p-4">
                  {s.image_url ? (
                    <img
                      src={getFullImageUrl(s.image_url)}
                      alt={s.title}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <Layers size={36} className="text-gray-300" />
                  )}

                  {/* Порядок: ручка для перетягування + стрілки */}
                  <div className="absolute top-3 left-3 flex items-center gap-0.5 bg-white/95 border border-gray-200 rounded-full px-1.5 py-1 shadow-sm">
                    <span
                      className="text-gray-300 hover:text-red-600 cursor-grab active:cursor-grabbing px-0.5"
                      title="Перетягніть картку, щоб змінити порядок"
                    >
                      <GripVertical size={14} />
                    </span>
                    <button
                      onClick={() => moveSchematic(s.id, -1)}
                      disabled={idx === 0}
                      title="Вище"
                      className={`p-0.5 rounded ${idx === 0 ? 'text-gray-200 cursor-default' : 'text-gray-500 hover:text-red-600'}`}
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      onClick={() => moveSchematic(s.id, 1)}
                      disabled={idx === schematics.length - 1}
                      title="Нижче"
                      className={`p-0.5 rounded ${idx === schematics.length - 1 ? 'text-gray-200 cursor-default' : 'text-gray-500 hover:text-red-600'}`}
                    >
                      <ArrowDown size={14} />
                    </button>
                  </div>
                  <div className="absolute top-3 right-3 bg-red-600 text-white text-xs font-bold px-2.5 py-1 rounded-full font-montserrat flex items-center gap-1 shadow-sm">
                    <MapPin size={12} />
                    {pluralPoints(s.hotspots_count)}
                  </div>
                </div>

                <div className="p-5 flex-1 flex flex-col">
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-800 text-xs font-montserrat font-bold">
                      {resolveOption(modelOptions, s.model, s.generation, (o) =>
                        mergedGenerationOptions(o).map((g) => g.name)
                      )?.category || s.model}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-600 text-xs font-manrope font-medium">
                      {s.generation}
                    </span>
                  </div>

                  <h3 className="font-montserrat font-bold text-gray-900 text-lg line-clamp-1 mb-1">
                    {s.title}
                  </h3>

                  <p className="text-xs text-gray-500 font-manrope mb-4">
                    {s.section} • {s.subsystem}
                  </p>

                  {(searchQuery.trim() ||
                    isSelectedGenerationRoot ||
                    (selectedSubtreeNodeIds != null && selectedSubtreeNodeIds.size > 1)) && (
                    <p
                      data-testid="epc-schematic-path"
                      className="text-xs text-gray-500 font-manrope mb-3 break-words"
                    >
                      Шлях: {actualPathForSchematic(s)}
                    </p>
                  )}

                  {orphanSchematics.some((o) => o.id === s.id) && (
                    <span className="mt-2 inline-flex self-start items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
                      <AlertCircle size={12} /> Без прив’язки до каталогу
                    </span>
                  )}
                  <div className="mt-auto pt-4 border-t border-gray-100 flex items-center justify-between">
                    <button
                      onClick={() => handleEdit(s.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold font-montserrat text-gray-700 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Edit2 size={14} /> Редагувати точки
                    </button>
                    <button
                      type="button"
                      data-testid={`epc-move-schematic-${s.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveTargetSchematic(s);
                        setMoveSelectedNodeId(null);
                        setMoveQuery('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold font-montserrat text-gray-700 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Move size={14} /> Перемістити
                    </button>
                    <button
                      onClick={() => handleDelete(s.id)}
                      className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 transition-colors"
                      title="Видалити"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
          </>
        )}
      </div>
    );
  }

  // RENDER: EDIT / PINNING CANVAS VIEW
  const selectedHotspot = selectedHotspotIdx !== null ? editingSchematic.hotspots[selectedHotspotIdx] : null;

  // Полотно редактора: бокс має пропорції ПОВЕРНУТОЇ картинки (при 90/270
  // сторони міняються місцями), картинка повертається CSS rotate() навколо
  // центра, а піни стоять у дисплейних відсотках (canonicalToDisplayPoint).
  // Кліки і перетягування переводяться назад у канонічні координати.
  const editorRotationDeg = normalizeRotationDeg(editingSchematic.rotation_deg);
  const editorIsQuarterTurn = editorRotationDeg === 90 || editorRotationDeg === 270;
  const editorKnownImageSize =
    editingSchematic.image_width && editingSchematic.image_height
      ? { width: editingSchematic.image_width, height: editingSchematic.image_height }
      : editorImageSize && editorImageSize.url === editingSchematic.image_url
        ? editorImageSize
        : null;
  const editorNatW = editorKnownImageSize?.width ?? 800;
  const editorNatH = editorKnownImageSize?.height ?? 600;

  return (
    <div className="space-y-6">
      {/* Top action bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
        <div className="flex items-center gap-3">
          <button
            onClick={closeEditor}
            className="p-2 text-gray-500 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <h1 className="text-xl font-black font-montserrat text-gray-900">
              {isNew ? 'Нова інтерактивна схема' : `Редагування: ${editingSchematic.title || 'Схема'}`}
            </h1>
            <p className="text-xs text-gray-500 font-manrope">
              Клікніть на зображення, щоб поставити точку деталі (hotspot)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1" aria-label="Поворот схеми">
            <button
              type="button"
              onClick={() => rotateSchematicBy(-90)}
              title="Повернути проти годинникової стрілки на 90 градусів"
              aria-label="Повернути на -90 градусів"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-xl transition-colors"
            >
              <RotateCcw size={18} />
            </button>
            <span className="min-w-[52px] text-center text-sm font-montserrat font-bold text-gray-700 tabular-nums">
              {normalizeRotationDeg(editingSchematic.rotation_deg)}°
            </span>
            <button
              type="button"
              onClick={() => rotateSchematicBy(90)}
              title="Повернути за годинниковою стрілкою на 90 градусів"
              aria-label="Повернути на 90 градусів"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-xl transition-colors"
            >
              <RotateCw size={18} />
            </button>
          </div>
          <button
            onClick={closeEditor}
            className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-xl text-sm font-montserrat font-bold transition-colors"
          >
            Скасувати
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white rounded-xl text-sm font-montserrat font-bold transition-colors shadow-sm"
          >
            <Save size={16} />
            {saving ? 'Збереження...' : 'Зберегти схему'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm font-manrope flex items-center gap-3">
          <AlertCircle size={18} className="shrink-0 text-red-600" />
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} className="text-xs underline shrink-0">Закрити</button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-green-50 border border-green-200 rounded-xl text-green-800 text-sm font-manrope flex items-center gap-3 animate-in fade-in slide-in-from-top-1 duration-150">
          <CheckCircle2 size={18} className="shrink-0 text-green-600" />
          <span className="flex-1">{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="text-xs underline shrink-0">Закрити</button>
        </div>
      )}

      {/* Незбережена чернетка після обриву сесії / закриття вкладки */}
      {draftToRestore && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-sm font-manrope flex flex-wrap items-center gap-3">
          <AlertCircle size={18} className="shrink-0 text-amber-600" />
          <span className="flex-1">
            Знайдено незбережену чернетку від{' '}
            <strong>
              {new Date(draftToRestore.savedAt).toLocaleString('uk-UA', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </strong>{' '}
            — у ній {draftToRestore.schematic.hotspots.length} точок.
          </span>
          <button
            onClick={() => {
              setEditingSchematic(draftToRestore.schematic);
              setSelectedHotspotIdx(
                draftToRestore.schematic.hotspots.length > 0 ? 0 : null
              );
              setDraftToRestore(null);
              setSuccessMsg('Чернетку відновлено — не забудьте зберегти схему');
            }}
            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-montserrat font-bold cursor-pointer"
          >
            Відновити
          </button>
          <button
            onClick={() => clearDraft(editingSchematic.id)}
            className="px-3 py-1.5 bg-white hover:bg-amber-100 border border-amber-300 rounded-lg text-xs font-montserrat font-bold cursor-pointer"
          >
            Відхилити
          </button>
        </div>
      )}

      {/* Metadata Form */}
      <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="md:col-span-2 min-w-0">
          <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            <span>Назва схеми / вузла *</span>
            <InfoTooltip text="Головна назва вузла на сайті. Відображається як H1 заголовок сторінки, у списках вибору, результатах пошуку та в хлібних крихтах (наприклад: «Передняя защита днища»)." />
          </label>
          <input
            type="text"
            value={editingSchematic.title}
            onChange={(e) => setEditingSchematic({ ...editingSchematic, title: e.target.value })}
            placeholder="напр. Передняя защита днища"
            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
          />
        </div>

        <div>
          <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            <span>Категорія (модель) *</span>
            <InfoTooltip
              text={
                TREE_FROM_CATALOG
                  ? 'Список моделей береться з розділу «Категорії». Нову модель створюйте там, тут вона з\'явиться сама.'
                  : 'Список береться з моделей дерева схем. Нову модель можна створити кнопкою «Створити нову категорію для схем» в заголовку сторінки схем.'
              }
            />
          </label>
          <select
            value={formCategory}
            onChange={(e) => {
              const option = modelOptions.find((o) => o.category === e.target.value);
              if (!option) {
                setFormCategory(e.target.value);
                return;
              }
              setFormCategory(option.category);
              // розділ і підсистема належать конкретній категорії — скидаємо
              setEditingSchematic({
                ...editingSchematic,
                model: option.model,
                generation: defaultGenerationFor(option),
                section: '',
                subsystem: ''
              });
              setSectionMode('catalog');
              setSubsystemMode('catalog');
            }}
            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
          >
            {!formCategory && <option value="">— оберіть категорію —</option>}
            {formCategory && !modelOptions.some((o) => o.category === formCategory) && (
              <option value={formCategory}>{formCategory} (немає в категоріях)</option>
            )}
            {modelOptions.map((o) => (
              <option key={o.category} value={o.category}>
                {o.category}
              </option>
            ))}
          </select>
        </div>

        {/* Покоління показуємо лише коли категорія його НЕ визначає.
            Для «Model 3 Highland» покоління вже в назві категорії — поле зайве. */}
        {activeCategoryOption?.pinned_generation ? (
          <div>
            <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
              <span>Покоління</span>
              <InfoTooltip text="Визначається категорією: «Model 3 Highland» уже означає покоління Highland, тому окремо його обирати не потрібно." />
            </label>
            <div className="w-full px-3 py-2 bg-gray-100 border border-gray-200 rounded-lg text-sm font-manrope text-gray-500">
              {editingSchematic.generation} — з категорії
            </div>
          </div>
        ) : activeCategoryOption && !categoryHasGenerations(activeCategoryOption) ? (
          <div>
            <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
              <span>Покоління</span>
              <InfoTooltip text="У категорії немає підкатегорій з роками в полі «Код», тому поколінь немає: схема лежить одразу в розділах." />
            </label>
            <div className="w-full px-3 py-2 bg-gray-100 border border-gray-200 rounded-lg text-sm font-manrope text-gray-500">
              Без покоління
            </div>
          </div>
        ) : (
          <div>
            <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
              <span>Покоління</span>
              <InfoTooltip text="Для базової моделі пропонуються покоління, які вже використані у схемах цієї моделі." />
            </label>
            <select
              value={editingSchematic.generation}
              onChange={(e) => setEditingSchematic({ ...editingSchematic, generation: e.target.value })}
              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
            >
              {(() => {
                const option = modelOptions.find((o) => o.category === formCategory);
                const list = option
                  ? Array.from(
                    new Set([
                      option.generation,
                      ...mergedGenerationOptions(option).map((g) => g.name),
                    ])
                  ).filter(Boolean)
                  : [];
                const withCurrent = editingSchematic.generation && !list.includes(editingSchematic.generation)
                  ? [editingSchematic.generation, ...list]
                  : list;
                return (
                  <>
                    {(option?.flat_count || 0) > 0 && (
                      <option value="">Без покоління</option>
                    )}
                    {withCurrent.map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </>
                );
              })()}
            </select>
          </div>
        )}

        <div>
          <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            Сортування
          </label>
          <input
            type="number"
            value={editingSchematic.sort_order}
            onChange={(e) => setEditingSchematic({ ...editingSchematic, sort_order: parseInt(e.target.value) || 0 })}
            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
          />
        </div>

        {/* Повний шлях одним рядком без обрізки: довгі назви у селектах
            скорочуються браузером, тому шлях додатково показуємо цілком. */}
        <div className="md:col-span-3 lg:col-span-5 min-w-0">
          <p className="text-xs text-gray-500 break-words">
            Поточний шлях:{' '}
            <span className="font-semibold text-gray-700">
              {(nodePathLabels(formSubcategoryId) || [
                formCategory || editingSchematic.model,
                activeCategoryOption && !categoryHasGenerations(activeCategoryOption)
                  ? ''
                  : editingSchematic.generation,
                editingSchematic.section,
                editingSchematic.subsystem,
              ])
                .filter(Boolean)
                .join(' › ') || 'не задано'}
            </span>
          </p>
        </div>

        <div className="md:col-span-2 min-w-0">
          {schemePlacement && (
            <div className="mb-1 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setEditingSchematic({
                    ...editingSchematic,
                    section: schemePlacement.section,
                    subsystem: schemePlacement.subsystem || editingSchematic.subsystem,
                  });
                  setSectionMode('catalog');
                  setSubsystemMode('catalog');
                  setSuccessMsg(
                    `Розділ і підсистему взято з каталогу за товаром: «${schemePlacement.section}»` +
                      (schemePlacement.subsystem ? ` / ${schemePlacement.subsystem}` : '')
                  );
                }}
                title={`У каталозі цей товар лежить у «${schemePlacement.section}»`}
                className="text-[11px] font-montserrat font-bold text-tesla-red hover:underline cursor-pointer"
              >
                Взяти розділ з товару
              </button>
            </div>
          )}
          <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            <span>Розділ (Section)</span>
            <InfoTooltip text="Береться з КАТАЛОГУ — верхній рівень підкатегорій обраної моделі («КУЗОВ», «ЗОВНІШНЄ ОЗДОБЛЕННЯ», «ХОДОВА ЧАСТИНА»). За цим списком клієнт ходить у схемах: авто → розділ → підсистема. Якщо вибрати зі списку, розділ ніколи не розʼїдеться на «КУЗОВ» / «Кузов» / «кузов»." />
          </label>
          {sectionMode === 'catalog' ? (
            <select
              value={editingSchematic.section}
              disabled={sectionOptionsLoading}
              onChange={(e) => {
                const value = e.target.value;
                if (value === CUSTOM_OPTION) {
                  setSectionMode('custom');
                  setEditingSchematic({ ...editingSchematic, section: '', subsystem: '' });
                  return;
                }
                setEditingSchematic({ ...editingSchematic, section: value, subsystem: '' });
              }}
              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none disabled:text-gray-400"
            >
              <option value="">
                {sectionOptionsLoading
                  ? 'Завантаження розділів…'
                  : sectionOptions.length === 0
                    ? '— розділів ще немає —'
                    : '— оберіть розділ —'}
              </option>
              {sectionOptions.map((option) => (
                <option key={option.section} value={option.section}>
                  {option.section}
                </option>
              ))}
              {!TREE_FROM_CATALOG && <option value={CUSTOM_OPTION}>Інший розділ (вписати вручну)</option>}
            </select>
          ) : (
            <div className="flex gap-2">
              <input
                type="text"
                value={editingSchematic.section}
                onChange={(e) => setEditingSchematic({ ...editingSchematic, section: e.target.value })}
                placeholder="напр. НАРУЖНЫЕ КРЕПЛЕНИЯ"
                className="flex-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setSectionMode('catalog')}
                className="px-3 py-2 text-xs font-montserrat font-bold text-tesla-red border border-red-200 rounded-lg hover:bg-red-50 transition-colors shrink-0"
              >
                Зі списку
              </button>
            </div>
          )}
          {sectionMode === 'custom' && (
            <p className="mt-1 text-[11px] text-gray-400 font-manrope">
              При збереженні схеми буде створено реальний розділ у дереві схем
              цієї моделі й схему буде привʼязано до нього.
            </p>
          )}
        </div>

        <div className="md:col-span-2">
          <label className="flex items-center text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            <span>Підсистема (Subsystem)</span>
            <InfoTooltip text="Підкатегорія всередині обраного розділу — теж з каталогу («ПЕРЕДНІЙ БАМПЕР», «ПЕРЕДНІ КРИЛА»). Саме за нею клієнт бачить останній крок перед схемою." />
          </label>
          {subsystemMode === 'catalog' && catalogSubsystems.length > 0 ? (
            <select
              value={editingSchematic.subsystem}
              onChange={(e) => {
                const value = e.target.value;
                if (value === CUSTOM_OPTION) {
                  setSubsystemMode('custom');
                  setEditingSchematic({ ...editingSchematic, subsystem: '' });
                  return;
                }
                setEditingSchematic({ ...editingSchematic, subsystem: value });
              }}
              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
            >
              <option value="">— оберіть підсистему —</option>
              {catalogSubsystems.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {!TREE_FROM_CATALOG && <option value={CUSTOM_OPTION}>Інша підсистема (вписати вручну)</option>}
            </select>
          ) : (
            <div className="flex gap-2">
              <input
                type="text"
                value={editingSchematic.subsystem}
                onChange={(e) => setEditingSchematic({ ...editingSchematic, subsystem: e.target.value })}
                placeholder="напр. Защита днища и диффузор"
                className="flex-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
              />
              {catalogSubsystems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSubsystemMode('catalog')}
                  className="px-3 py-2 text-xs font-montserrat font-bold text-tesla-red border border-red-200 rounded-lg hover:bg-red-50 transition-colors shrink-0"
                >
                  Зі списку
                </button>
              )}
            </div>
          )}
          {editingSchematic.section && catalogSubsystems.length === 0 && sectionOptions.length > 0 && (
            <p className="mt-1 text-[11px] text-gray-400 font-manrope">
              У каталозі цей розділ без підрозділів — впишіть підсистему вручну.
            </p>
          )}
          {subsystemMode === 'custom' && (
            <p className="mt-1 text-[11px] text-gray-400 font-manrope">
              При збереженні схеми буде створено реальний підрозділ у дереві схем
              усередині обраного розділу.
            </p>
          )}
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            Категорія / підсистема (прив'язка)
          </label>
          <select
            value={formSubcategoryId ?? ''}
            onChange={(e) => {
              const raw = e.target.value;
              const nextId = raw ? Number(raw) : null;
              setFormSubcategoryId(nextId);
              // Прив'язка - джерело істини: одразу підставляємо шлях із
              // каталогу, щоб схема не губилась після перенесення вузла.
              const placement = placementForSubcategory(nextId);
              if (placement) {
                setFormCategory(placement.category);
                // Нова схема: назву, підставлену з попередньої прив'язки (або порожню),
                // міняємо на назву нової підкатегорії; вписану вручну не чіпаємо.
                const previousAutoTitle = editingSchematic.subsystem || editingSchematic.section || '';
                const keepTitle =
                  !isNew || (editingSchematic.title.trim() !== '' && editingSchematic.title !== previousAutoTitle);
                setEditingSchematic({
                  ...editingSchematic,
                  title: keepTitle
                    ? editingSchematic.title
                    : placement.subsystem || placement.section || editingSchematic.title,
                  model: placement.model,
                  generation: placement.generation,
                  section: placement.section,
                  subsystem: placement.subsystem,
                });
                setSectionMode('catalog');
                setSubsystemMode('catalog');
              }
            }}
            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
          >
            <option value="">
              — без категорії (не показувати у схемах) —
            </option>
            {subcategoryBindingOptions.map((option) => (
              <option key={`bind-${option.id}`} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-gray-400 font-manrope">
            Прив'язка за id: перейменування або перенесення вузла дерева схем не
            відриває схему - шлях перерахується автоматично. Без прив'язки схема
            не показується на сайті.
          </p>
        </div>

        <div className="md:col-span-1">
          <label className="block text-xs font-bold font-montserrat text-gray-700 uppercase mb-1">
            Зображення схеми
          </label>
          <label className="flex items-center justify-center gap-2 px-3 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-xs font-bold font-montserrat cursor-pointer transition-colors border border-red-200">
            <Upload size={14} />
            {uploadingImage ? 'Завантаження...' : 'Завантажити фото'}
            <input
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="hidden"
            />
          </label>
          {(() => {
            // Стартова картинка схеми без зображення - фото обраної підкатегорії
            // (фото для схем, інакше фото каталогу); далі можна замінити.
            const node =
              formSubcategoryId != null && formSubcategoryId > 0
                ? schematicTreeModels.flatMap((m) => m.nodes || []).find((n) => n.id === formSubcategoryId)
                : null;
            if (!node?.image || editingSchematic?.image_url) return null;
            return (
              <button
                type="button"
                data-testid="schematic-take-category-photo"
                onClick={() =>
                  setEditingSchematic((prev) => (prev ? { ...prev, image_url: node.image as string } : prev))
                }
                className="mt-1.5 w-full px-3 py-1.5 rounded-lg text-xs font-bold font-montserrat border border-gray-200 text-gray-700 hover:bg-gray-50"
              >
                Взяти фото категорії
              </button>
            );
          })()}
          <p className="mt-1.5 text-[11px] text-gray-400 font-manrope leading-snug">
            Для різкого наближення на сайті — картинка від <strong>2000 px</strong> по ширині
            (оптимально 2800–3000 px).
          </p>
          <div className="mt-2">
            <div className="text-[10px] font-bold font-montserrat text-gray-500 uppercase mb-1">
              Або взяти за посиланням (EPC Tesla)
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={imageUrlInput}
                onChange={(e) => setImageUrlInput(e.target.value)}
                placeholder="https://epc.tesla.com/resources/images/..."
                className="flex-1 min-w-0 px-2 py-1.5 border border-gray-200 rounded-lg text-[11px] font-manrope focus:outline-none focus:ring-2 focus:ring-red-300"
              />
              <button
                type="button"
                onClick={handleUploadFromUrl}
                disabled={uploadingByUrl || !imageUrlInput.trim()}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-montserrat font-bold transition-colors ${
                  uploadingByUrl || !imageUrlInput.trim()
                    ? 'bg-gray-100 text-gray-400'
                    : 'bg-gray-900 text-white hover:bg-tesla-red cursor-pointer'
                }`}
              >
                {uploadingByUrl ? '…' : 'Взяти'}
              </button>
            </div>
            <p className="mt-1 text-[10px] text-gray-400 font-manrope leading-snug">
              Посилання працює лише там, де сервер віддає картинку без блокувань (epc.tesla.com
              блокує — віддає 403). Для Tesla: скопіюйте картинку в браузері та натисніть
              <strong> ⌘V / Ctrl+V </strong> будь-де на цій сторінці — завантажиться оригінал.
            </p>
          </div>
          {imageQualityHint && (
            <p className="mt-1.5 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5 font-manrope leading-snug">
              {imageQualityHint}
            </p>
          )}
        </div>
      </div>

      {/* Main Canvas & Hotspots Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Interactive diagram canvas */}
        <div className="lg:col-span-7 bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold font-montserrat uppercase text-gray-600 flex items-center gap-1.5">
              <MapPin size={16} className="text-red-600" />
              Полотно схеми (клікніть щоб додати точку або перетягніть існуючу)
            </span>
            <span className="text-xs text-gray-400 font-manrope">
              Всього точок: {editingSchematic.hotspots.length}
            </span>
          </div>

          {/* Repositioning Banner Alert */}
          {isRepositioningMode && selectedHotspot && (
            <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-3 text-xs font-manrope text-amber-900 animate-in fade-in duration-150 shadow-2xs">
              <div className="flex items-center gap-2">
                <Target size={16} className="text-amber-600 shrink-0 animate-spin" />
                <span>
                  <strong>Режим переміщення:</strong> клікніть на зображенні схеми, щоб перемістити <strong>Точку #{selectedHotspot.number}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsRepositioningMode(false)}
                className="px-2.5 py-1 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg font-montserrat font-bold text-[11px] shrink-0 cursor-pointer"
              >
                Скасувати
              </button>
            </div>
          )}

          <div
            ref={imageContainerRef}
            tabIndex={0}
            onClick={handleCanvasClick}
            style={
              editingSchematic.image_url
                ? {
                    aspectRatio: editorIsQuarterTurn
                      ? `${editorNatH} / ${editorNatW}`
                      : `${editorNatW} / ${editorNatH}`,
                  }
                : undefined
            }
            className={`relative w-full border border-gray-200 rounded-xl overflow-hidden bg-gray-50 select-none ${
              editingSchematic.image_url ? '' : 'min-h-[380px] '
            }flex items-center justify-center outline-none focus:ring-2 focus:ring-red-300 ${
              isRepositioningMode ? 'cursor-crosshair ring-2 ring-amber-400' : 'cursor-crosshair'
            }`}
          >
            {editingSchematic.image_url ? (
              <img
                src={getFullImageUrl(editingSchematic.image_url)}
                alt="Схема"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setEditorImageSize({
                      url: editingSchematic.image_url,
                      width: img.naturalWidth,
                      height: img.naturalHeight,
                    });
                    // Д8: існуюча картинка <2000px - той самий amber-банер
                    // якості, що й при новому завантаженні. Для >=2000px
                    // нічого не робимо (завантаження лишає свій підпис).
                    if (img.naturalWidth < 2000) {
                      describeQuality(img.naturalWidth, img.naturalHeight);
                    }
                  }
                }}
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: editorIsQuarterTurn ? `${(editorNatW / editorNatH) * 100}%` : '100%',
                  height: editorIsQuarterTurn ? `${(editorNatH / editorNatW) * 100}%` : '100%',
                  transform: `translate(-50%, -50%) rotate(${editorRotationDeg}deg)`,
                  transition: 'transform 200ms ease',
                }}
                className="block object-contain pointer-events-none"
              />
            ) : (
              <div className="text-center p-10 text-gray-400 font-manrope">
                <Upload size={40} className="mx-auto mb-2 text-gray-300" />
                <p className="text-sm font-medium">Завантажте зображення схеми вгорі</p>
              </div>
            )}

            {/* Hotspot Pins (Draggable & Clickable) */}
            {editingSchematic.image_url && editingSchematic.hotspots.map((h, idx) => {
              const isSelected = selectedHotspotIdx === idx;
              const isDragging = draggingIdx === idx;
              const displayPoint = canonicalToDisplayPoint(h.x, h.y, editorRotationDeg);
              return (
                <div
                  key={idx}
                  style={{
                    left: `${displayPoint.x}%`,
                    top: `${displayPoint.y}%`,
                    transform: 'translate(-50%, -50%)',
                    touchAction: 'none'
                  }}
                  tabIndex={0}
                  onMouseDown={(e) => handlePinMouseDown(idx, e)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedHotspotIdx(idx);
                    // Фокус іде на полотно, щоб ⌘C копіював точку, а не текст в інпуті
                    focusCanvas();
                  }}
                  className={`absolute w-7 h-7 rounded-full flex items-center justify-center font-montserrat font-black text-xs transition-transform shadow-md cursor-grab active:cursor-grabbing select-none ${
                    isDragging
                      ? 'bg-red-700 text-white ring-4 ring-amber-400 scale-135 z-30 shadow-xl'
                      : isSelected
                      ? 'bg-red-600 text-white ring-4 ring-red-300 ring-offset-1 scale-125 z-20 shadow-red-500/40'
                      : 'bg-red-600 text-white hover:scale-110 z-10'
                  }`}
                  title={`Точка #${h.number}: ${h.name} (Затисніть для перетягування)`}
                >
                  {h.number}
                </div>
              );
            })}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-gray-400 font-manrope">
            <span className="flex items-center gap-1.5">
              <Info size={12} className="shrink-0" />
              Перетягуйте точки мишкою по схемі або натисніть «Перемістити кліком» праворуч
            </span>
            <span className="flex items-center gap-1.5">
              <Copy size={12} className="shrink-0" />
              <strong className="font-montserrat text-gray-500">⌘C</strong> — копіювати точку,
              <strong className="font-montserrat text-gray-500">⌘V</strong> — вставити копію
              {pointClipboard && (
                <span className="text-red-600 font-manrope">
                  (у буфері точка #{pointClipboard.number})
                </span>
              )}
            </span>
          </div>
        </div>

        {/* Right: Hotspots editor & details */}
        <div className="lg:col-span-5 bg-white p-5 rounded-2xl border border-gray-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-gray-100">
            <h3 className="font-montserrat font-bold text-gray-900 text-base">
              {selectedHotspot ? `Редагування точки #${selectedHotspot.number}` : 'Список деталей вузла'}
            </h3>
            {selectedHotspot && (
              <div className="flex items-center gap-3">
                <button
                  onClick={() => handleDuplicateHotspot(selectedHotspotIdx!)}
                  title="Створити копію цієї точки (⌘C, потім ⌘V). Одна деталь часто стоїть у кількох місцях схеми."
                  className="text-xs text-gray-700 hover:text-red-600 flex items-center gap-1 font-montserrat font-bold cursor-pointer"
                >
                  <Copy size={14} /> Копіювати точку
                </button>
                <button
                  onClick={() => handleDeleteHotspot(selectedHotspotIdx!)}
                  className="text-xs text-red-600 hover:text-red-700 flex items-center gap-1 font-montserrat font-bold cursor-pointer"
                >
                  <Trash2 size={14} /> Видалити
                </button>
              </div>
            )}
          </div>

          {selectedHotspot && selectedHotspotIdx !== null ? (
            <div className="space-y-4">
              {(() => {
                const copies = editingSchematic
                  ? editingSchematic.hotspots.filter(
                      (h, i) => i !== selectedHotspotIdx && h.number === selectedHotspot.number
                    ).length
                  : 0;
                return copies > 0 ? (
                  <div className="flex items-start gap-2 text-[11px] font-manrope text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-2.5 py-2">
                    <Link2 size={13} className="shrink-0 mt-0.5" />
                    <span>
                      Ця деталь стоїть ще в {copies} {copies === 1 ? 'місці' : 'місцях'} схеми
                      під тим самим номером. Зміни парт-номера, назви та варіантів
                      застосовуються лише до цієї точки - копії редагуйте окремо.
                    </span>
                  </div>
                ) : null;
              })()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold font-montserrat text-gray-700 mb-1">
                    Номер на схемі
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={
                      numberDraft[selectedHotspotIdx!] !== undefined
                        ? numberDraft[selectedHotspotIdx!]
                        : String(selectedHotspot.number)
                    }
                    onChange={(e) =>
                      setNumberDraft((prev) => ({
                        ...prev,
                        // лишаємо тільки цифри: поле можна повністю очистити
                        [selectedHotspotIdx!]: e.target.value.replace(/[^0-9]/g, ''),
                      }))
                    }
                    onBlur={() => {
                      const raw = numberDraft[selectedHotspotIdx!];
                      if (raw === undefined) return;
                      const parsed = parseInt(raw, 10);
                      handleUpdateHotspot(
                        selectedHotspotIdx,
                        'number',
                        Number.isFinite(parsed) && parsed > 0 ? parsed : selectedHotspot.number
                      );
                      setNumberDraft((prev) => {
                        const next = { ...prev };
                        delete next[selectedHotspotIdx!];
                        return next;
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    onFocus={(e) => e.target.select()}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope"
                  />
                  <span className="block text-[10px] text-gray-400 font-manrope mt-1">
                    Можна очистити поле й вписати будь-який номер, напр. 7
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-bold font-montserrat text-gray-700 mb-1">
                    Парт-номер (Tesla)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={selectedHotspot.part_number || ''}
                      onChange={(e) => handleUpdateHotspot(selectedHotspotIdx, 'part_number', e.target.value)}
                      placeholder="напр. 1499151-00-C"
                      className="w-full pl-3 pr-9 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope font-mono"
                    />
                    <button
                      type="button"
                      title="Скопіювати парт-номер у буфер обміну"
                      onClick={() => copyPartNumber(selectedHotspot.part_number)}
                      className="absolute right-1.5 top-1.5 p-1 text-gray-400 hover:text-red-600 hover:bg-white rounded-md transition-colors cursor-pointer"
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold font-montserrat text-gray-700 mb-1">
                  Назва деталі
                </label>
                <input
                  type="text"
                  value={selectedHotspot.name}
                  onChange={(e) => handleUpdateHotspot(selectedHotspotIdx, 'name', e.target.value)}
                  placeholder="напр. Защита переднего подрамника"
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-manrope"
                />
              </div>

              {/* Coordinates info & Move button */}
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200/80 space-y-2">
                <div className="text-xs font-manrope text-gray-600 flex items-center justify-between">
                  <span>Положення на схемі:</span>
                  <span className="font-mono font-bold text-gray-900 bg-white px-2 py-0.5 rounded border border-gray-200">
                    X: {selectedHotspot.x}% • Y: {selectedHotspot.y}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsRepositioningMode(!isRepositioningMode)}
                  className={`w-full py-2 px-3 rounded-lg text-xs font-montserrat font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    isRepositioningMode
                      ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-sm ring-2 ring-amber-300'
                      : 'bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 shadow-2xs'
                  }`}
                >
                  <Target size={14} className={isRepositioningMode ? 'animate-spin' : 'text-red-600'} />
                  <span>
                    {isRepositioningMode
                      ? 'Клікніть на схемі для переміщення (або скасуйте)'
                      : 'Перемістити точку кліком на фото'}
                  </span>
                </button>
              </div>

              {/* Variants Section */}
              <div className="pt-2">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-bold font-montserrat text-gray-700 uppercase">
                    Варіанти наявності та цін
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setVariantModalTarget('new');
                      setVariantModalStep('choice');
                      setProductSearchQuery(selectedHotspot?.part_number || '');
                      setFilterBySchematicModel(true);
                      setIsVariantModalOpen(true);
                    }}
                    className="text-xs text-red-600 hover:text-red-700 font-montserrat font-bold flex items-center gap-1 cursor-pointer bg-red-50 hover:bg-red-100/80 px-2.5 py-1 rounded-lg transition-colors"
                  >
                    <Plus size={14} /> Додати варіант
                  </button>
                </div>

                <div ref={variantsListRef} className="space-y-3 max-h-80 overflow-y-auto pr-1">
                  {(selectedHotspot.variants || []).map((v, varIdx) => {
                    const linkedProd = v.product_id ? catalogProducts.find((p) => p.id === v.product_id) : null;
                    return (
                      <div
                        key={varIdx}
                        data-variant-idx={varIdx}
                        onDragOver={(e) => {
                          if (dragVariantIdx === null || dragVariantIdx === varIdx) return;
                          e.preventDefault();
                          setDragVariantOverIdx(varIdx);
                        }}
                        onDragLeave={() =>
                          setDragVariantOverIdx((prev) => (prev === varIdx ? null : prev))
                        }
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragVariantIdx === null) return;
                          handleDropVariant(selectedHotspotIdx!, dragVariantIdx, varIdx);
                        }}
                        onDragEnd={() => {
                          setDragVariantIdx(null);
                          setDragVariantOverIdx(null);
                        }}
                        className={`bg-gray-50 p-3 rounded-xl border space-y-2.5 text-xs transition-all ${
                          flashVariantIdx === varIdx
                            ? 'border-red-400 ring-2 ring-red-200 bg-red-50/50'
                            : dragVariantOverIdx === varIdx
                              ? 'border-red-500 ring-2 ring-red-200'
                              : 'border-gray-200'
                        } ${dragVariantIdx === varIdx ? 'opacity-50' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          {/* draggable ТІЛЬКИ на ручці: інакше виділення тексту
                              в полі назви починало перетягувати рядок */}
                          <span
                            draggable
                            onDragStart={(e) => {
                              setDragVariantIdx(varIdx);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', String(varIdx));
                            }}
                            className="cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 shrink-0"
                            title="Перетягніть за цю ручку, щоб змінити порядок"
                          >
                            <GripVertical size={14} />
                          </span>
                          <input
                            type="text"
                            value={v.product_id && linkedProd ? linkedProd.name : v.name}
                            readOnly={Boolean(v.product_id && linkedProd)}
                            onChange={(e) => handleUpdateVariant(selectedHotspotIdx, varIdx, 'name', e.target.value)}
                            placeholder="напр. Оригинал б/у"
                            title={
                              v.product_id && linkedProd
                                ? 'Назва береться з товару каталогу — змініть її в картці товару'
                                : 'Власна назва (товар не привʼязано)'
                            }
                            className={`font-montserrat font-bold px-2 py-1 border rounded-md text-xs flex-1 ${
                              v.product_id && linkedProd
                                ? 'bg-emerald-50/60 border-emerald-200 text-emerald-950'
                                : 'bg-white border-gray-200 text-gray-800'
                            }`}
                          />
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveVariant(selectedHotspotIdx!, varIdx, -1)}
                              disabled={varIdx === 0}
                              title="Вище"
                              className={`p-0.5 rounded ${varIdx === 0 ? 'text-gray-200 cursor-default' : 'text-gray-400 hover:text-red-600 cursor-pointer'}`}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveVariant(selectedHotspotIdx!, varIdx, 1)}
                              disabled={varIdx === (selectedHotspot.variants || []).length - 1}
                              title="Нижче"
                              className={`p-0.5 rounded ${
                                varIdx === (selectedHotspot.variants || []).length - 1
                                  ? 'text-gray-200 cursor-default'
                                  : 'text-gray-400 hover:text-red-600 cursor-pointer'
                              }`}
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteVariant(selectedHotspotIdx, varIdx)}
                              className="text-gray-400 hover:text-red-600 p-1 cursor-pointer"
                              title="Видалити варіант"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        {/* Linked Catalog Product status */}
                        {v.product_id ? (
                          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 overflow-hidden">
                              <div className="w-5 h-5 rounded bg-emerald-600 text-white flex items-center justify-center shrink-0">
                                <Check size={12} />
                              </div>
                              <div className="truncate">
                                <span className="font-montserrat font-bold text-emerald-950 text-[11px] block truncate">
                                  {linkedProd ? linkedProd.name : v.name}
                                </span>
                                <span className="text-[10px] text-emerald-700 font-mono">
                                  {linkedProd?.detail_number ? `Арт: ${linkedProd.detail_number} • ` : ''}
                                  {linkedProd ? `${linkedProd.priceUAH} ₴ • ` : ''}
                                  {linkedProd && !linkedProd.inStock
                                    ? 'немає в наявності'
                                    : 'в наявності'}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => openProductPicker(selectedHotspotIdx!, varIdx)}
                                className="px-1.5 py-0.5 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 rounded text-[10px] font-montserrat font-bold transition-colors cursor-pointer"
                              >
                                Змінити
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateVariant(selectedHotspotIdx, varIdx, 'product_id', null)}
                                className="p-1 text-emerald-600 hover:text-red-600 transition-colors cursor-pointer"
                                title="Відв'язати від каталогу"
                              >
                                <Unlink size={13} />
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => openProductPicker(selectedHotspotIdx, varIdx)}
                              className="w-full py-1.5 px-2 bg-white hover:bg-red-50 text-gray-700 hover:text-red-700 border border-dashed border-gray-300 hover:border-red-300 rounded-lg text-[11px] font-montserrat font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <LinkIcon size={12} />
                              <span>Прив'язати товар з каталогу</span>
                            </button>
                            <p className="text-[10px] text-gray-400 font-manrope leading-tight">
                              Товару немає в каталозі — на сайті покажемо{' '}
                              <strong className="text-gray-500">«Немає в наявності»</strong> без ціни.
                            </p>
                          </div>
                        )}

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <span className="text-gray-400 block mb-0.5 font-medium">
                              Тип
                              {v.product_id && (
                                <span className="text-[9px] text-emerald-600 block">
                                  береться з товару
                                </span>
                              )}
                            </span>
                            <select
                              value={v.type || 'original'}
                              onChange={(e) => handleUpdateVariant(selectedHotspotIdx, varIdx, 'type', e.target.value)}
                              className="w-full bg-white p-1 border border-gray-200 rounded text-xs"
                            >
                              <option value="original">Оригінал</option>
                              <option value="analog">Аналог</option>
                            </select>
                          </div>
                          <div>
                            <span className="text-gray-400 block mb-0.5 font-medium">Стан</span>
                            <select
                              value={v.condition || 'new'}
                              onChange={(e) => handleUpdateVariant(selectedHotspotIdx, varIdx, 'condition', e.target.value)}
                              className="w-full bg-white p-1 border border-gray-200 rounded text-xs"
                            >
                              <option value="new">Новий</option>
                              <option value="used">Б/В</option>
                            </select>
                          </div>
                          <div>
                            <span className="text-gray-400 block mb-0.5 font-medium">
                              Ціна (₴){v.product_id ? '' : ' — довідково'}
                            </span>
                            <input
                              type="number"
                              value={v.priceUAH}
                              disabled={Boolean(v.product_id)}
                              title={
                                v.product_id
                                  ? 'Ціна береться з каталогу — тут не редагується'
                                  : 'На сайті не показується, доки товар не привʼязано до каталогу'
                              }
                              onChange={(e) => handleUpdateVariant(selectedHotspotIdx, varIdx, 'priceUAH', parseFloat(e.target.value) || 0)}
                              className={`w-full p-1 border border-gray-200 rounded font-bold text-xs ${
                                v.product_id ? 'bg-gray-100 text-gray-500' : 'bg-white'
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-gray-500 font-manrope">
                Оберіть точку на зображенні або зі списку нижче:
              </p>
              <div className="space-y-2 max-h-[420px] overflow-y-auto">
                {editingSchematic.hotspots.map((h, idx) => (
                  <div
                    key={idx}
                    onClick={() => setSelectedHotspotIdx(idx)}
                    className="p-3 bg-gray-50 hover:bg-red-50 rounded-xl border border-gray-200 cursor-pointer transition-colors flex items-center justify-between gap-2 group"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-full bg-red-600 text-white font-montserrat font-bold text-xs flex items-center justify-center shrink-0">
                        {h.number}
                      </span>
                      <div className="min-w-0">
                        <div className="font-montserrat font-bold text-gray-900 text-xs truncate">
                          {h.name}
                        </div>
                        <div className="text-[11px] font-mono text-gray-400 truncate">
                          {h.part_number || 'Не вказано парт-номер'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs text-gray-500 font-manrope">
                        {h.variants?.length || 0} вар.
                      </span>
                      <button
                        type="button"
                        title="Копіювати точку (одна деталь може стояти в кількох місцях)"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDuplicateHotspot(idx);
                        }}
                        className="p-1 text-gray-400 hover:text-red-600 hover:bg-white rounded-md transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                      >
                        <Copy size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal: Add or Link Product to Variant */}
      {isVariantModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl border border-gray-100 max-w-2xl w-full overflow-hidden animate-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 bg-gray-50/70">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center">
                  <Package size={16} />
                </div>
                <h3 className="font-montserrat font-bold text-sm text-gray-900">
                  {variantModalStep === 'choice'
                    ? 'Оберіть спосіб додавання варіанту'
                    : 'Вибір товару з каталогу магазину'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsVariantModalOpen(false)}
                className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            {variantModalStep === 'choice' ? (
              <div className="p-5 space-y-4">
                <p className="text-xs text-gray-500 font-manrope">
                  Ви можете підв'язати реальний товар із каталогу запчастин або створити довільний варіант вручну:
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setVariantModalStep('search')}
                    className="p-4 rounded-xl border-2 border-red-500/80 bg-red-50/40 hover:bg-red-50 text-left transition-all group cursor-pointer hover:shadow-md active:scale-98"
                  >
                    <div className="w-10 h-10 rounded-lg bg-red-600 text-white flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                      <Search size={18} />
                    </div>
                    <h4 className="font-montserrat font-bold text-sm text-gray-900 group-hover:text-red-600 transition-colors">
                      З прив'язкою до товару
                    </h4>
                    <p className="text-xs text-gray-500 font-manrope mt-1 leading-relaxed">
                      Пошук серед товарів для <strong>{editingSchematic.model}</strong>. Автоматично підтягне назву, ціну, залишок та ID.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsVariantModalOpen(false);
                      if (selectedHotspotIdx !== null) {
                        handleAddVariant(selectedHotspotIdx);
                      }
                    }}
                    className="p-4 rounded-xl border border-gray-200 hover:border-gray-300 bg-gray-50/60 hover:bg-gray-100/70 text-left transition-all group cursor-pointer active:scale-98"
                  >
                    <div className="w-10 h-10 rounded-lg bg-gray-200 text-gray-700 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                      <Edit2 size={18} />
                    </div>
                    <h4 className="font-montserrat font-bold text-sm text-gray-900">
                      Створити вручну
                    </h4>
                    <p className="text-xs text-gray-500 font-manrope mt-1 leading-relaxed">
                      Без прив'язки до складської картки товару. Ручний ввід назви, типу (оригінал/аналог), стану та ціни.
                    </p>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-5 space-y-3.5">
                {/* Search & Model filter */}
                <div className="space-y-2">
                  <div className="relative">
                    <input
                      type="text"
                      value={productSearchQuery}
                      onChange={(e) => setProductSearchQuery(e.target.value)}
                      placeholder={`Пошук запчастини за назвою або артикулом...`}
                      className="w-full pl-9 pr-8 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-manrope focus:ring-2 focus:ring-red-500 focus:outline-none"
                      autoFocus
                    />
                    <Search size={15} className="absolute left-3 top-3 text-gray-400" />
                    {productSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setProductSearchQuery('')}
                        className="absolute right-2.5 top-2.5 text-gray-400 hover:text-gray-600"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  {/* Область пошуку: той самий шлях, що й у каталозі */}
                  <div className="flex flex-wrap items-center gap-1.5 px-1">
                    <button
                      type="button"
                      disabled={nodeProductIds.length === 0}
                      onClick={() => setPickerScope('node')}
                      title={
                        nodeProductIds.length > 0
                          ? 'Товари цієї підкатегорії каталогу'
                          : 'Спершу оберіть розділ і підсистему схеми'
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-montserrat font-bold transition-colors ${
                        pickerScope === 'node' && nodeProductIds.length > 0
                          ? 'bg-tesla-red text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40'
                      }`}
                    >
                      {editingSchematic?.subsystem
                        ? `Вузол «${editingSchematic.subsystem}» · ${
                            formCategory || editingSchematic?.model || '—'
                          } · ${pickerGenerationLabel}`
                        : `Вузол схеми · ${formCategory || editingSchematic?.model || '—'} · ${pickerGenerationLabel}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickerScope('model')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-montserrat font-bold transition-colors ${
                        pickerScope === 'model'
                          ? 'bg-tesla-red text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      Уся модель «{formCategory || editingSchematic?.model}»
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickerScope('all')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-montserrat font-bold transition-colors ${
                        pickerScope === 'all'
                          ? 'bg-tesla-red text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      Весь каталог
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-xs font-manrope px-1">
                    <label className="flex items-center gap-2 cursor-pointer select-none text-gray-700 font-medium">
                      <input
                        type="checkbox"
                        checked={onlyInStock}
                        onChange={(e) => setOnlyInStock(e.target.checked)}
                        className="rounded text-red-600 focus:ring-red-500"
                      />
                      <span>Тільки в наявності</span>
                    </label>
                    <span className="text-gray-400">
                      {catalogLoading ? 'Завантаження...' : `Знайдено: ${filteredCatalogProducts.length}`}
                    </span>
                  </div>
                </div>

                {/* Products List */}
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {filteredCatalogProducts
                    .slice(0, 40)
                    .map((p) => (
                      <div
                        key={p.id}
                        className="p-2.5 rounded-xl border border-gray-200 hover:border-red-300 hover:bg-red-50/30 transition-all flex items-center justify-between gap-3 group"
                      >
                        <div className="flex items-center gap-3 overflow-hidden">
                          {p.image ? (
                            <img
                              src={p.image}
                              alt={p.name}
                              className="w-10 h-10 object-contain rounded-lg border border-gray-200 bg-white shrink-0"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-400 shrink-0">
                              <Package size={16} />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="font-montserrat font-bold text-xs text-gray-900 group-hover:text-red-600 transition-colors line-clamp-2 leading-snug">
                              {p.name}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-gray-400 font-manrope">
                              {p.detail_number && (
                                <span className="font-mono text-gray-700 bg-gray-100 px-1.5 py-0.2 rounded">
                                  {p.detail_number}
                                </span>
                              )}
                              <span>{p.inStock !== false ? '• В наявності' : '• Під замовлення'}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right">
                            <div className="font-montserrat font-bold text-xs text-gray-900">
                              {p.priceUAH} ₴
                            </div>
                            {p.priceUSD ? (
                              <div className="text-[10px] text-gray-400">${p.priceUSD}</div>
                            ) : null}
                          </div>

                          {(() => {
                            const alreadyLinked = (selectedHotspot?.variants || []).some(
                              (v) => v.product_id === p.id
                            );
                            return (
                          <button
                            type="button"
                            disabled={alreadyLinked}
                            title={alreadyLinked ? 'Цей товар уже додано в цю точку' : 'Додати цей товар як варіант'}
                            onClick={() => {
                              if (selectedHotspotIdx === null) return;
                              // Тип беремо з товару каталогу (він же показується на
                              // сайті). Бренд — лише як запасний варіант.
                              const isOriginal = p.part_type
                                ? p.part_type === 'original'
                                : Boolean(p.brand && /tesla/i.test(p.brand));
                              const isUsed = Boolean(/вживан|б\/в|used/i.test(`${p.name} ${p.category || ''}`));

                              if (variantModalTarget === 'new') {
                                const currentVars = selectedHotspot.variants || [];
                                const newVar: HotspotVariant = {
                                  name: p.name,
                                  product_id: p.id,
                                  type: isOriginal ? 'original' : 'analog',
                                  condition: isUsed ? 'used' : 'new',
                                  priceUAH: p.priceUAH || 0,
                                  priceUSD: p.priceUSD || Math.round((p.priceUAH || 0) / 41),
                                  inStock: p.inStock !== false
                                };
                                handleUpdateHotspot(selectedHotspotIdx, 'variants', [...currentVars, newVar]);
                                // Показуємо, що саме додали: підсвітка + прокрутка
                                setFlashVariantIdx(currentVars.length);

                                // Парт-номер точки - лише вручну (без підстановки з товару).
                              } else {
                                const { varIdx } = variantModalTarget;
                                const updatedVars = [...(selectedHotspot.variants || [])];
                                updatedVars[varIdx] = {
                                  ...updatedVars[varIdx],
                                  product_id: p.id,
                                  name: p.name,
                                  priceUAH: p.priceUAH || updatedVars[varIdx].priceUAH,
                                  priceUSD: p.priceUSD || updatedVars[varIdx].priceUSD,
                                  inStock: p.inStock !== false
                                };
                                handleUpdateHotspot(selectedHotspotIdx, 'variants', updatedVars);
                              }

                              setIsVariantModalOpen(false);

                              // Екосистема: розділ і підсистему схеми беремо з
                              // каталогу за товаром — не треба вписувати вручну
                              const placement = resolveProductPlacement(p);
                              if (placement && !editingSchematic.section) {
                                setEditingSchematic((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        section: placement.section,
                                        subsystem: placement.subsystem || prev.subsystem,
                                      }
                                    : prev
                                );
                                setSectionMode('catalog');
                                setSubsystemMode('catalog');
                                setSuccessMsg(
                                  `Товар "${p.name}" прив'язано. Розділ «${placement.section}»` +
                                    (placement.subsystem ? ` / ${placement.subsystem}` : '') +
                                    ' підставлено з каталогу.'
                                );
                              } else {
                                setSuccessMsg(`Товар "${p.name}" успішно прив'язано!`);
                              }
                            }}
                            className={`px-3 py-1.5 rounded-lg font-montserrat font-bold text-xs transition-colors shadow-xs ${
                              alreadyLinked
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                : 'bg-red-600 hover:bg-red-700 text-white cursor-pointer active:scale-95'
                            }`}
                          >
                            {alreadyLinked ? 'Вже додано' : 'Обрати'}
                          </button>
                            );
                          })()}
                        </div>
                      </div>
                    ))}

                  {catalogLoading && (
                    <div className="flex items-center justify-center gap-2 py-6 text-gray-400 text-xs font-manrope">
                      <span className="w-4 h-4 border-2 border-gray-300 border-t-red-500 rounded-full animate-spin" />
                      Завантаження товарів каталогу...
                    </div>
                  )}

                  {!catalogLoading && filteredCatalogProducts.length === 0 && (
                    <div className="text-center py-6 text-gray-400 text-xs font-manrope space-y-1">
                      <p>Нічого не знайдено.</p>
                      {filterBySchematicModel && (
                        <p className="text-[11px]">
                          Увімкнено фільтр «тільки для {editingSchematic.model}» — зніміть його,
                          щоб шукати серед усіх {catalogProducts.length} товарів.
                        </p>
                      )}
                    </div>
                  )}

                  {!catalogLoading && filteredCatalogProducts.length > 40 && (
                    <div className="text-center pt-1 text-[11px] text-gray-400 font-manrope">
                      Показано перші 40 із {filteredCatalogProducts.length} — уточніть пошук
                    </div>
                  )}
                </div>

                {/* Back to choice */}
                <div className="pt-2 border-t border-gray-100 flex justify-between items-center">
                  <button
                    type="button"
                    onClick={() => setVariantModalStep('choice')}
                    className="text-xs text-gray-500 hover:text-gray-900 font-manrope cursor-pointer"
                  >
                    ← Назад до вибору варіанту
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsVariantModalOpen(false)}
                    className="px-3 py-1 bg-gray-100 hover:bg-gray-200 rounded-lg text-xs font-montserrat font-bold text-gray-700 cursor-pointer"
                  >
                    Закрити
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
