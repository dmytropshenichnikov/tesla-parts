import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Layers,
  Search,
  MapPin,
  ChevronRight,
  Car,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Filter,
  Check,
  Package
} from 'lucide-react';
import { api } from '../services/api';
import { Currency, SchematicSummary, SavedCar, SchematicModelOption, SchematicSectionGroup, SchematicLevelItem, SchematicTreeNode, Product } from '../types';
import { slugify } from '../utils/slugify';
import {
  catalogGenerationKey,
  compareSchematicListItems,
  generationKeysMatch,
  isBaseGeneration,
  normalizeGenerationKey,
} from '../utils/schematicGeneration';
import { GarageModal } from './GarageModal';
import { mediaUrl } from '../utils/media';
import { thumbUrl } from '../utils/imageUrl';
import { formatCurrency } from '../utils/currency';
import SeoHead from './SeoHead';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000';

const ALL_MODELS = '__all__';
const ALL_GENERATIONS = 'Всі покоління';
/** Плоскі розділи кореня моделі - не всередині жодного покоління (BEZPEKA, KOLESA у Model X/S) */
const FLAT_GENERATION = '__flat__';
/** «Усі підсистеми розділу» */
const ALL_SUBSYSTEMS = '__all_subsystems__';

const findTreePath = (
  nodes: SchematicTreeNode[],
  id: number,
  trail: SchematicTreeNode[] = []
): SchematicTreeNode[] | null => {
  for (const node of nodes) {
    const next = [...trail, node];
    if (node.id === id) return next;
    const found = findTreePath(node.children || [], id, next);
    if (found) return found;
  }
  return null;
};

const resolveLegacyTreePath = (
  nodes: SchematicTreeNode[],
  section: string,
  subsystem: string
): SchematicTreeNode[] => {
  const want = [section, subsystem].filter(Boolean);
  if (want.length === 0) return [];
  const norm = (v: string) => (v || '').trim().toLowerCase();
  const walk = (list: SchematicTreeNode[], trail: SchematicTreeNode[]): SchematicTreeNode[] | null => {
    for (const node of list) {
      const next = [...trail, node];
      const names = next.map((n) => norm(n.name));
      // Збіг має завершуватись на останньому очікуваному рівні; якщо section
      // проміжний (напр. «КУЗОВ» під «ТЕСТ ПЕРЕМІЩЕННЯ»), шукаємо піддерево.
      if (names[names.length - 1] === norm(want[want.length - 1])) {
        const tail = names.slice(-want.length);
        if (tail.every((v, i) => v === norm(want[i]))) {
          // якщо передано section+subsystem, потрібно щоб section був предком subsystem
          return next;
        }
      }
      const found = walk(node.children || [], next);
      if (found) return found;
    }
    return null;
  };
  return walk(nodes, []) || [];
};

/** «1 схема / 2 схеми / 5 схем» - для підпису під моделлю */
const pluralSchemes = (n: number) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'схема';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'схеми';
  return 'схем';
};

/**
 * Моделі та покоління більше не дублюються хардкодом - вони приходять
 * з категорій каталогу (`/schematics/model-options`), тож фільтр схем
 * завжди збігається з категоріями магазину.
 */
const resolveOption = (
  options: SchematicModelOption[],
  model?: string | null,
  generation?: string | null
): SchematicModelOption | null => {
  if (!model || options.length === 0) return null;
  const lowModel = model.toLowerCase();
  const direct = options.filter((o) => o.category.toLowerCase() === lowModel);
  const byModel = options.filter(
    (o) => o.model.toLowerCase() === lowModel && !direct.includes(o)
  );
  const pool = [...direct, ...byModel];
  if (pool.length === 0) return null;

  // Покоління уточнює модель: «Model 3» + «Highland» → саме категорія
  // «Model 3 Highland», а не базова «Model 3».
  const gen = (generation || '').trim().toLowerCase();
  if (gen && gen !== 'всі покоління') {
    const variant = pool.find((o) => {
      if (o.category === o.model) return false;
      const suffix = o.category.replace(o.model, '').trim().toLowerCase();
      return Boolean(suffix) && (gen.includes(suffix) || suffix.includes(gen));
    });
    if (variant) return variant;
    const matched = pool.find((o) => o.generations.some((g) => g.toLowerCase() === gen));
    if (matched) return matched;
  }

  return direct[0] || byModel.find((o) => o.category === o.model) || byModel[0];
};

/**
 * Картинка вузла. Обробка (обрізка полів + білий фон) робиться НА СЕРВЕРІ під
 * час завантаження в адмінці, тому тут просто показуємо файл - без жодних
 * перемальовувань у браузері (раніше через це картинка встигала блимнути сірим).
 */
/**
 * Картинка вузла. БЕЗ ховер-зуму: картки в каталозі схем не мають «підстрибувати»
 * при наведенні (прохання з відео) - лишається тільки підсвітка рамки/тіні самої картки.
 */
const NodeImage: React.FC<{ src: string; alt: string }> = ({ src, alt }) => (
  <img
    src={src}
    alt={alt}
    width={1414}
    height={1000}
    loading="lazy"
    decoding="async"
    className="max-w-full max-h-full w-auto h-auto object-contain"
  />
);

/**
 * Розміщення фото вузла (photo_placement з API). Маппинг режимів:
 * - left (і відсутнє/невідоме значення) - поточна поведінка: фото зліва від назви;
 * - none - без фото взагалі;
 * - right - фото справа від назви, стрілка лишається крайнім елементом;
 * - top/bottom - фото того самого розміру над/під рядком з назвою;
 * - photo - великий фотоблок на всю ширину картки над рядком з назвою.
 */
type PhotoPlacement = 'photo' | 'none' | 'left' | 'right' | 'top' | 'bottom';

const resolvePhotoPlacement = (value?: string | null): PhotoPlacement => {
  switch ((value || '').trim().toLowerCase()) {
    case 'photo':
      return 'photo';
    case 'none':
      return 'none';
    case 'right':
      return 'right';
    case 'top':
      return 'top';
    case 'bottom':
      return 'bottom';
    default:
      return 'left';
  }
};

const NodePhotoBox: React.FC<{
  src?: string | null;
  alt: string;
  placement: PhotoPlacement;
}> = ({ src, alt, placement }) => {
  if (placement === 'none') return null;
  const boxClass =
    placement === 'photo'
      ? 'w-full h-[170px] sm:h-[210px] shrink-0 flex items-center justify-center'
      : placement === 'top' || placement === 'bottom'
        ? 'w-full h-[118px] sm:h-[145px] shrink-0 flex items-center justify-center'
        : 'w-[42%] min-w-[104px] max-w-[190px] h-[118px] sm:h-[145px] shrink-0 flex items-center justify-center';
  return (
    <div className={boxClass}>
      {src ? <NodeImage src={src} alt={alt} /> : <Layers size={30} className="text-gray-300" />}
    </div>
  );
};

/** Меню схем - лише гілки зі схемами: моделі й покоління без схем не показуємо. */
const withSchematicsOnly = (options: SchematicModelOption[]): SchematicModelOption[] =>
  options
    .filter((o) => (o.schematics_count || 0) > 0)
    .map((o) => {
      // Приховане покоління не відкривається і з посилання - тоді «усі покоління».
      const generation_nodes = o.generation_nodes?.filter((n) => (n.count ?? 1) > 0);
      // Покоління з вузлами - за вузлами: однакові назви (два «Classic» з
      // різними роками) не зливаються. Без вузлів - як раніше за назвами.
      const generations = o.generation_nodes?.length
        ? (generation_nodes || []).map((n) => n.name)
        : o.generations.filter(
            (g) => (new Map((o.generation_nodes || []).map((n) => [n.name, n.count])).get(g) ?? 1) > 0
          );
      const generation = generations.includes(o.generation) ? o.generation : generations[0] ?? o.generation;
      return { ...o, generations, generation, generation_nodes };
    });

export const SchemesCatalog: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  /**
   * Шлях до схеми живе в URL: авто → розділ → підсистема → схема.
   * Кожен крок - новий запис в історії, тому кнопка «Назад» (у браузері чи на
   * сторінці) повертає рівно на попередній крок, а не викидає на початок.
   */
  const goToStep = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(window.location.search);
    // Id вузла ходить парою з назвою кроку: крок змінили чи скинули без id -
    // id теж скидаємо, щоб старий вузол не тягнувся в новий вибір.
    const withIds: Record<string, string | null> = { ...patch };
    if (('model' in patch || 'generation' in patch) && !('gen_id' in patch)) {
      withIds.gen_id = null;
    }
    Object.entries(withIds).forEach(([key, value]) => {
      if (!value) next.delete(key);
      else next.set(key, value);
    });
    if ('path' in patch) {
      setSelectedPathIds(
        (patch.path || '')
          .split(',')
          .map((v) => parseInt(v, 10))
          .filter((v) => Number.isFinite(v))
      );
    }
    if ('section' in patch || 'subsystem' in patch) {
      setLegacyPathNames(
        [patch.section || '', patch.subsystem || ''].filter(Boolean)
      );
    }
    setSearchParams(next, { replace });
  };
  /**
   * «Назад» крокує каскадом по нашій же послідовності, а не в історію браузера:
   * підсистема → розділ → вибір авто. Інакше перехід із зовнішнього посилання
   * викидав би зі схеми на попередню сторінку сайту.
   */
  const stepBack = () => {
    if (activeSearch) {
      resetSearch();
      return;
    }
    if (showAllSchematics) {
      goToStep({ all: null }, true);
      return;
    }
    if (selectedPathIds.length > 1) {
      goToStep({ path: selectedPathIds.slice(0, -1).join(','), nodeall: null, section: null, subsystem: null }, true);
      return;
    }
    // Розділ моделі без покоління обирається на кроці 2 - «Назад» веде туди ж.
    if (selectedGen === FLAT_GENERATION) {
      goToStep({ generation: null, gen_id: null, path: null, nodeall: null, section: null, subsystem: null, all: null }, true);
      return;
    }
    if (selectedPathIds.length === 1 || legacyPathNames.length > 0) {
      goToStep({ path: null, nodeall: null, section: null, subsystem: null, all: null }, true);
      return;
    }
    if (selectedModel) {
      goToStep(
        { model: null, generation: null, section: null, subsystem: null, all: null },
        true
      );
      return;
    }
    navigate('/schemes');
  };

  // Автовідкриття єдиної схеми прибрано: дерево схем розкривається тільки
  // кліком - список схем лишається видимим, і схему відкриває вже рядок списку.
  // Ключ вибірника, за яким реально завантажено поточний список схем: відповідь,
  // що прийшла пізніше за наступний клік, не лягає у стан під чужий вибірник.
  const loadedKeyRef = useRef('');
  const selectionKeyRef = useRef('');
  const [schematics, setSchematics] = useState<SchematicSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [modelOptions, setModelOptions] = useState<SchematicModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [selectedGen, setSelectedGen] = useState<string>(ALL_GENERATIONS);
  // Id вузла покоління з меню: однойменні покоління (два «Classic» після
  // перенесення) не зливаються - схеми й розділи беруться з його піддерева.
  const [selectedGenId, setSelectedGenId] = useState<number | null>(null);
  // Шлях до схеми як у каталозі: розділ → підсистема → схема
  const [tree, setTree] = useState<SchematicTreeNode[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [modelLevelSchematics, setModelLevelSchematics] = useState<SchematicLevelItem[]>([]);
  const [generationLevelSchematics, setGenerationLevelSchematics] = useState<SchematicLevelItem[]>([]);
  const [selectedPathIds, setSelectedPathIds] = useState<number[]>([]);
  const [legacyPathNames, setLegacyPathNames] = useState<string[]>([]);
  const [showAllSchematics, setShowAllSchematics] = useState(false);
  // Вузли розділу, у яких для обраного покоління є ВЛАСНА схема. Решта вузлів
  // веде на базову схему («Стандартна») - у списку підсистем це видно бейджем.
  // null = ще не знаємо, тому бейджів не показуємо.
  const [ownGenSubsystems, setOwnGenSubsystems] = useState<string[] | null>(null);
  // Деталі каталогу, що відповідають обраній підсистемі
  const [subsystemParts, setSubsystemParts] = useState<Product[]>([]);
  const [subsystemCatalog, setSubsystemCatalog] = useState<{ id: number; name: string } | null>(null);
  const [searchInput, setSearchInput] = useState<string>('');
  const [activeSearch, setActiveSearch] = useState<string>('');
  const [vinBanner, setVinBanner] = useState<string | null>(null);
  // Ключ поточного вибірника - рахуємо ПІД ЧАС РЕНДЕРУ зі стану, а не всередині
  // fetch-ефекту: той завершується достроково (напр. після «Назад», коли список
  // схем не вантажимо), і ключ-порівняння ставав простроченим з обох боків  - 
  // автовідкриття знову стріляло по старому списку.
  const selectionKey = [
    selectedModel, selectedGen, selectedGenId ?? '', selectedPathIds.join(','),
    showAllSchematics ? 'all' : '', activeSearch,
  ].join('|');
  useEffect(() => {
    selectionKeyRef.current = selectionKey;
  });

  // Покоління: похідні значення рахуємо ДО ефектів, бо вони входять у deps.
  const activeModelObj = modelOptions.find((o) => o.category === selectedModel) || null;
  const hasFlatSections = (activeModelObj?.flat_count || 0) > 0;
  const availableGenerationsRaw =
    activeModelObj &&
    ((!activeModelObj.pinned_generation && activeModelObj.generations.length > 1) ||
      hasFlatSections)
      ? [...activeModelObj.generations, ...(hasFlatSections ? [FLAT_GENERATION] : [])]
      : [];
  // Одна сутність - один чип: «Classic» і «Classic 2017-2023» нормалізуються
  // в один ключ і лишаються одним значенням (підпис беремо з вузла каталогу).
  const availableGenerations = availableGenerationsRaw.filter((gen, index, arr) => {
    const key = normalizeGenerationKey(gen);
    return arr.findIndex((g) => normalizeGenerationKey(g) === key) === index;
  });
  // Поки рік/покоління не обрано - розділи не показуємо: інакше список змішаний
  // (Classic + Highland разом), і людина знову бачить «схеми не ті».
  const needsGeneration = availableGenerations.length > 0 && selectedGen === ALL_GENERATIONS;
  // Картки поколінь - за вузлами (id): два «Classic» з різними роками - дві картки.
  type GenerationNode = NonNullable<SchematicModelOption['generation_nodes']>[number];
  const generationNodes: GenerationNode[] = activeModelObj?.generation_nodes || [];
  const generationChoices: { key: string; name: string; node?: GenerationNode }[] =
    availableGenerations.length === 0
      ? []
      : generationNodes.length > 0 && generationNodes.every((node) => node.node_id)
        ? generationNodes.map((node) => ({ key: `n${node.node_id}`, name: node.name, node }))
        : availableGenerations
            .filter((gen) => gen !== FLAT_GENERATION)
            .map((gen) => ({ key: gen, name: gen }));
  // Розділи прямо в моделі (не в поколінні) - на кроці 2 окремими картками поруч
  // із поколіннями, як в адмінці. Окремої ступені «Без покоління» немає.
  const [flatTree, setFlatTree] = useState<SchematicTreeNode[]>([]);
  const isFlatSelected = selectedGen === FLAT_GENERATION;

  // Garage state
  const [isGarageOpen, setIsGarageOpen] = useState(false);
  const [activeCar, setActiveCar] = useState<SavedCar | null>(null);

  // Поточний розділ і його підсистеми
  const BackButton = (
    <button
      type="button"
      onClick={stepBack}
      title="Назад до попереднього кроку"
      className="inline-flex min-h-[44px] items-center justify-center gap-1 px-2 -my-[10px] text-xs font-bold font-montserrat text-gray-400 hover:text-tesla-red transition-colors cursor-pointer shrink-0"
    >
      <ArrowLeft size={13} />
      Назад
    </button>
  );

  const isFallbackSubsystem = (name?: string | null) =>
    (name || '').trim().toLowerCase() === 'інше';

  const selectedTreePath = useMemo(
    () =>
      selectedPathIds.length
        ? findTreePath(tree, selectedPathIds[selectedPathIds.length - 1]) || []
        : [],
    [tree, selectedPathIds]
  );
  const selectedNode = selectedTreePath.length
    ? selectedTreePath[selectedTreePath.length - 1]
    : null;
  const showNodeAll = searchParams.get('nodeall') === '1';
  const nodeChildren = (selectedNode?.children || []).filter(
    (child) => !isFallbackSubsystem(child.name)
  );
  // Переходимо до схем, коли обрано листок дерева (або натиснуто «усі схеми вузла»).
  const needsChildStep = Boolean(selectedNode) && nodeChildren.length > 0 && !showNodeAll;
  const canShowSchemes =
    Boolean(selectedModel) &&
    (showAllSchematics ||
      (tree.length > 0 && selectedTreePath.length > 0 && !needsChildStep));

  // Старі URL з section/subsystem: шукаємо відповідний шлях у дереві.
  useEffect(() => {
    if (selectedPathIds.length > 0 || tree.length === 0 || legacyPathNames.length === 0) return;
    const resolved = resolveLegacyTreePath(tree, legacyPathNames[0] || '', legacyPathNames[1] || '');
    if (resolved.length > 0) {
      setSelectedPathIds(resolved.map((n) => n.id));
    }
  }, [tree, legacyPathNames, selectedPathIds.length]);

  // Авто-відкриття єдиної схеми підсистеми прибрано навмисно (єдине правило
  // «закрито на вході»): після кліку по підсистемі лишається видимим список
  // схем, і окрему схему відкриває лише клік по її рядку в списку.

  // Дерево розділів ще не завантажено - не знаємо, чи потрібен крок підсистеми.
  // Поки не готові, список схем НЕ показуємо і НЕ вантажимо: інакше на reload
  // сторінки з розділом в URL між картками підсистем на долю секунди блимає
  // чужий блок «Вузли та схеми (0)» + «Завантаження схем...» (відео 12.10).


  // Категорії каталогу - джерело моделей і поколінь для фільтрів.
  // Нічого не підставляємо автоматично: спершу користувач має обрати своє авто,
  // і лише потім ми показуємо вузли та схеми.
  useEffect(() => {
    api.getSchematicModelOptions().then((options) => {
      setModelOptions(withSchematicsOnly(options));
    });
  }, []);

  const searchKey = searchParams.toString();
  useEffect(() => {
    if (modelOptions.length === 0) return;

    const vinParam = searchParams.get('vin');
    const modelParam = searchParams.get('model');
    const genParam = searchParams.get('generation');
    const rawGenId = parseInt(searchParams.get('gen_id') || '', 10);
    const genIdParam = Number.isFinite(rawGenId) ? rawGenId : undefined;
    let resolvedGenId: number | null = null;

    if (modelParam || genParam || genIdParam) {
      const option = resolveOption(modelOptions, modelParam || genParam || '', genParam);
      if (option) {
        setSelectedModel(option.category);
        // Повна мітка («Palladium 2021-2025») і короткий ключ («Palladium»)
        // ведуть на те саме покоління: звіряємо з generations і з
        // generation_nodes (name/label/code), підсумок - канонічне імʼя.
        const normalizedGen = (value: string) => value.trim().toLowerCase();
        const exactGen = genParam
          ? option.generations.find((g) => normalizedGen(g) === normalizedGen(genParam))
          : undefined;
        const nodeGen = genParam
          ? option.generation_nodes?.find(
              (node) =>
                [node.name, node.label, node.code].some(
                  (v) => v && normalizedGen(v) === normalizedGen(genParam)
                ) ||
                generationKeysMatch(node.name, genParam) ||
                generationKeysMatch(node.label, genParam)
            )
          : undefined;
        // Id вузла з посилання - точний вибір серед однойменних поколінь.
        const idGen = genIdParam
          ? option.generation_nodes?.find((node) => node.node_id === genIdParam)
          : undefined;
        resolvedGenId = idGen?.node_id ?? nodeGen?.node_id ?? null;
        setSelectedGenId(resolvedGenId);
        const shortKey = genParam ? catalogGenerationKey(genParam, option.category) : '';
        const keyGen = shortKey
          ? option.generations.find((g) => generationKeysMatch(g, shortKey))
          : undefined;
        setSelectedGen(
          idGen?.name ||
            exactGen ||
            nodeGen?.name ||
            keyGen ||
            // Розділ моделі без покоління: «__flat__» або порожнє покоління з
            // посилань сторінки схеми (крихти Model X) разом з обраним розділом.
            ((genParam === FLAT_GENERATION || (!genParam && !genIdParam)) &&
            (option.flat_count || 0) > 0 &&
            Boolean(searchParams.get('path'))
              ? FLAT_GENERATION
              : ALL_GENERATIONS)
        );
      } else {
        setSelectedGenId(null);
      }
    }

    // Кроки шляху теж читаємо з URL - «Назад» працює покроково
    const pathParam = (searchParams.get('path') || '')
      .split(',')
      .map((v) => parseInt(v, 10))
      .filter((v) => Number.isFinite(v));
    setSelectedPathIds(pathParam);
    setLegacyPathNames(
      [searchParams.get('section') || '', searchParams.get('subsystem') || ''].filter(Boolean)
    );
    setShowAllSchematics(searchParams.get('all') === '1');
    // Рядок пошуку теж живе в URL: посиланням на знайдену схему можна
    // поділитись, а «Назад» повертає до результатів пошуку.
    const queryParam = searchParams.get('q') || '';
    setActiveSearch(queryParam);
    setSearchInput(queryParam);
    if (!modelParam && !genParam && !genIdParam) {
      setSelectedModel('');
      setSelectedGen(ALL_GENERATIONS);
      setSelectedGenId(null);
    }

    if (vinParam && vinParam.length === 17) {
      api.decodeVin(vinParam).then(res => {
        if (res.is_valid && res.model) {
          const option = resolveOption(modelOptions, res.model, res.generation);
          if (option) {
            setSelectedModel(option.category);
            setSelectedGen(ALL_GENERATIONS);
            setSelectedGenId(null);
            setSelectedPathIds([]);
            setLegacyPathNames([]);
          }
          const newCar: SavedCar = {
            id: `car_${Date.now()}`,
            vin: res.vin,
            model: res.model,
            year: res.year,
            drive: res.drive,
            plant: res.plant,
            generation: res.generation || 'Стандартне',
            description: res.description || `Tesla ${res.model} ${res.year || ''}`
          };
          localStorage.setItem('tesla_garage_active_car', JSON.stringify(newCar));
          setActiveCar(newCar);
          window.dispatchEvent(new CustomEvent('garage-car-changed'));
          setVinBanner(`Розпізнано за VIN: Tesla ${res.model} ${res.year || ''} (${res.generation || ''})`);
        }
      }).catch(console.error);
    }
  }, [searchKey, modelOptions]);

  useEffect(() => {
    loadActiveCar();
    const handleGarageUpdate = () => loadActiveCar();
    window.addEventListener('garage-car-changed', handleGarageUpdate);
    return () => window.removeEventListener('garage-car-changed', handleGarageUpdate);
  }, [modelOptions]);

  // Дерево розділів для обраного авто: розділи - після вибору покоління,
  // схеми рівня моделі - вже на кроці моделі, покоління - на його кроці.
  useEffect(() => {
    if (!selectedModel) {
      setTree([]);
      setModelLevelSchematics([]);
      setGenerationLevelSchematics([]);
      return;
    }
    let cancelled = false;
    if (needsGeneration) {
      setTree([]);
      setGenerationLevelSchematics([]);
      setSectionsLoading(false);
      api
        .getSchematicLevelData({ model: selectedModel })
        .then((data) => {
          if (!cancelled) setModelLevelSchematics(data.model_schematics || []);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    setSectionsLoading(true);
    api
      .getSchematicLevelData({
        model: selectedModel,
        generation:
          selectedGen && selectedGen !== ALL_GENERATIONS ? selectedGen : undefined,
        generation_node_id:
          selectedGen && selectedGen !== ALL_GENERATIONS && selectedGen !== FLAT_GENERATION
            ? selectedGenId
            : null,
        // Покоління показує лише власні схеми; база - на Classic.
        own_only:
          !!selectedGen && selectedGen !== ALL_GENERATIONS && !isBaseGeneration(selectedGen),
      })
      .then((data) => {
        if (!cancelled) {
          setTree(data.tree || []);
          setGenerationLevelSchematics(data.generation_schematics || []);
          setModelLevelSchematics(data.model_schematics || []);
        }
      })
      .finally(() => {
        if (!cancelled) setSectionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedModel, selectedGen, selectedGenId]);

  // Розділи моделі без покоління - для карток на кроці 2 (поруч із поколіннями).
  useEffect(() => {
    if (!selectedModel || !hasFlatSections) {
      setFlatTree([]);
      return;
    }
    let cancelled = false;
    api
      .getSchematicLevelData({
        model: selectedModel,
        generation: FLAT_GENERATION,
        own_only: !isBaseGeneration(FLAT_GENERATION),
      })
      .then((data) => {
        if (!cancelled) setFlatTree(data.tree || []);
      })
      .catch(() => {
        if (!cancelled) setFlatTree([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedModel, hasFlatSections]);

  // Які вузли мають власну схему обраного покоління (Highland, Juniper).
  // Без цього людина бачила «Highland» в іконці й базову схему за кліком -
  // тепер базова помічена ще на кроці вибору підсистеми.
  useEffect(() => {
    if (
      !selectedModel ||
      !selectedGen ||
      selectedGen === ALL_GENERATIONS ||
      isBaseGeneration(selectedGen)
    ) {
      setOwnGenSubsystems(null);
      return;
    }
    let cancelled = false;
    api
      .getSchematics({
        model: selectedModel,
        generation: selectedGen,
        node_id: selectedGen !== FLAT_GENERATION ? selectedGenId : null,
      })
      .then((list) => {
        if (cancelled) return;
        setOwnGenSubsystems(
          list
            .filter((item) => !isBaseGeneration(item.generation))
            .map((item) => (item.subsystem || '').trim().toLowerCase())
        );
      })
      .catch(() => {
        if (!cancelled) setOwnGenSubsystems(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedModel, selectedGen, selectedGenId]);

  // На кроці «підсистема» підтягуємо деталі саме цього вузла з каталогу
  useEffect(() => {
    if (!selectedModel || !selectedNode || selectedNode.children.length > 0) {
      setSubsystemParts([]);
      setSubsystemCatalog(null);
      return;
    }

    let cancelled = false;
    (async () => {
      const generation =
        selectedGen && selectedGen !== ALL_GENERATIONS && selectedGen !== FLAT_GENERATION
          ? selectedGen
          : undefined;
      const parentName =
        selectedTreePath.length > 1
          ? selectedTreePath[selectedTreePath.length - 2].name
          : undefined;
      const info = await api.getSubcategoryForSubsystem({
        model: selectedModel,
        node_id: selectedNode.id,
        subsystem: selectedNode.name,
        generation,
        section: parentName,
      });
      if (cancelled) return;
      if (info.products && info.products.length > 0) {
        setSubsystemCatalog({
          id: info.subcategory_id ?? 0,
          name: info.subcategory_name || selectedNode.name,
        });
        setSubsystemParts(info.products);
        return;
      }
      if (!info.subcategory_id) {
        setSubsystemParts([]);
        setSubsystemCatalog(null);
        return;
      }
      setSubsystemCatalog({
        id: info.subcategory_id,
        name: info.subcategory_name || selectedNode.name,
      });
      const products = await api
        .getProducts({ subId: info.subcategory_id, limit: 6 })
        .catch(() => []);
      if (!cancelled) setSubsystemParts(products || []);
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedModel, selectedNode, selectedGen, selectedTreePath]);

  // Вантажимо схеми, коли обрано авто. Виняток - пошук за парт-номером:
  // він має працювати й без вибору моделі (шукаємо по всьому каталогу схем).
  useEffect(() => {
    if (!selectedModel && !activeSearch) return;
    // Поки користувач обирає розділ/підсистему, список схем не вантажимо
    if (selectedModel && !activeSearch && !canShowSchemes) return;
    // Фіксуємо, ПІД ЯКИЙ вибірник йде запит: відповідь, що прийшла пізніше за
    // наступний клік (out-of-order), ігноруємо - інакше старий список лягав
    // у стан і автовідкриття вело на чужу схему.
    loadSchematics(selectionKey);
    // canShowSchemes у залежностях: на reload дерево розділів під'їжджає
    // ПІСЛЯ відновлення шляху з URL, і без цього fetch не перезапускався  - 
    // список схем вічно висів на «Завантаження схем...».
  }, [selectedModel, selectedGen, selectedGenId, activeSearch, selectedPathIds, showAllSchematics, canShowSchemes]);

  const loadActiveCar = () => {
    try {
      const saved = localStorage.getItem('tesla_garage_active_car');
      if (saved) {
        const parsed: SavedCar = JSON.parse(saved);
        setActiveCar(parsed);
        // Гараж - лише підказка. Модель НЕ підставляємо автоматично, інакше
        // з авто в гаражі неможливо подивитись схеми іншої машини.
      } else {
        setActiveCar(null);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const loadSchematics = async (requestKey?: string) => {
    try {
      setLoading(true);
      setError(null);

      const option = selectedModel === ALL_MODELS
        ? null
        : modelOptions.find((o) => o.category === selectedModel);

      // Бекенд сам розуміє складені назви категорій («Model 3 Highland» →
      // Model 3 + покоління Highland), тому передаємо саме категорію.
      // Без обраної моделі (пошук за номером) - шукаємо по всіх схемах.
      const apiModel = option
        ? option.category
        : (selectedModel === ALL_MODELS ? undefined : selectedModel || undefined);

      const apiGen = selectedGen === ALL_GENERATIONS ? undefined : selectedGen;

      const data = await api.getSchematics({
        model: apiModel,
        generation: apiGen,
        node_id: activeSearch
          ? undefined
          : selectedPathIds.length
            ? selectedPathIds[selectedPathIds.length - 1]
            : apiGen && apiGen !== FLAT_GENERATION && selectedGenId
              ? selectedGenId
              : undefined,
        q: activeSearch || undefined
      });
      // Відповідь із запізненням (користувач вже клікнув далі) - викидаємо,
      // щоб старий список не підміняв свіжий і не відкривав чужу схему.
      if (requestKey && requestKey !== selectionKeyRef.current) return;
      loadedKeyRef.current = requestKey || selectionKeyRef.current;
      setSchematics(data);
    } catch (err: any) {
      setError(err.message || 'Помилка завантаження схем');
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = searchInput.trim();
    // If it's a 17-character VIN, let's open garage modal with it or decode it!
    if (val.length === 17) {
      setIsGarageOpen(true);
      return;
    }
    setActiveSearch(val);
    // Пошук за номером деталі - наскрізний по ВСІХ моделях: клієнт хоче
    // знайти, де стоїть деталь, а не звузити її до обраного авто. Тому
    // скидаємо кроки шляху й тримаємо пошук в URL (крок в історії).
    goToStep({
      q: val || null,
      model: null,
      generation: null,
      section: null,
      subsystem: null,
      all: null,
    });
  };

  const resetSearch = () => {
    setActiveSearch('');
    setSearchInput('');
    goToStep({ q: null });
  };

  const getFullImageUrl = (url: string) => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  };

  // Вибір авто: окремо реальні моделі й окремо аксесуари.
  // «Всі моделі» прибрано навмисно - схеми завжди привʼязані до конкретного авто.
  // Показуємо рівно ті категорії, які адміністратор лишив видимими
  // в «Схемах запчастин (EPC)» (перемикач «око» в Категоріях).
  const carOptions = modelOptions.filter((o) => o.show_in_schematics !== false);

  // Номери кроків рахуємо динамічно: якщо кроку покоління немає,
  // наступні зсуваються, щоб нумерація була послідовною.
  const generationNode = (gen: string) =>
    (selectedGenId && gen === selectedGen
      ? activeModelObj?.generation_nodes?.find((item) => item.node_id === selectedGenId)
      : undefined) ||
    activeModelObj?.generation_nodes?.find(
      (item) => item.name === gen || generationKeysMatch(item.name, gen) || generationKeysMatch(item.label, gen),
    );
  const generationLabel = (gen: string) => {
    if (gen === FLAT_GENERATION) return 'Без покоління';
    if (!gen || gen === ALL_GENERATIONS) return gen;
    return generationNode(gen)?.label || (gen === "Стандартна" ? "Classic" : gen);
  };
  // Розділ моделі без покоління обрано вже на кроці 2 - далі нумерація з 3.
  const sectionStepNumber =
    availableGenerations.length > 0 ? (isFlatSelected ? 2 : 3) : 2;
  const subsystemStepNumber = sectionStepNumber + 1;

  return (
    <>
      <SeoHead
        title="Схеми запчастин Tesla | TeslaPartsCenter"
        description="Каталог схем запчастин Tesla Model 3, Model Y, Model S і Model X з номерами деталей."
      />
    <div className="container mx-auto px-4 py-6 max-w-7xl">
      {/* Breadcrumbs */}
      <nav className="flex items-center gap-2 text-xs text-gray-500 font-manrope mb-6">
        <Link to="/" className="inline-flex items-center py-1 hover:text-tesla-red transition-colors">
          Головна
        </Link>
        <ChevronRight size={14} className="text-gray-400" />
        <span className="text-gray-900 font-semibold">Схеми запчастин Tesla</span>
      </nav>

      {/* Hero / Title Section */}
      <div className="mb-8">
        <h1 className="text-3xl sm:text-4xl font-black font-montserrat text-tesla-dark tracking-tight">
          Схеми запчастин Tesla
        </h1>
        <p className="text-sm sm:text-base text-gray-500 font-manrope mt-2 max-w-2xl">
          Інтерактивні складальні схеми вузлів (EPC) та сумісні оригінальні деталі й якісні аналоги для вашої комплектації.
        </p>
      </div>

      {vinBanner && (
        <div className="mb-6 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={20} className="text-emerald-600 flex-shrink-0" />
            <span className="font-montserrat font-bold text-sm">{vinBanner}</span>
          </div>
          <button
            onClick={() => setVinBanner(null)}
            className="text-xs font-bold text-emerald-700 hover:text-emerald-950 underline cursor-pointer"
          >
            Закрити
          </button>
        </div>
      )}

      {/* Search & Garage Banner */}
      <div className="bg-white p-6 rounded-3xl border border-gray-100 shadow-sm mb-8 space-y-4">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
          <form onSubmit={handleSearchSubmit} className="flex-1 flex gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="VIN або парт-номер деталі (напр. 1499151-00-C)..."
                className="w-full pl-11 pr-4 py-3.5 bg-gray-50 border border-gray-200 rounded-2xl text-[16px] md:text-sm font-manrope focus:outline-none focus:ring-2 focus:ring-tesla-red focus:bg-white transition-all shadow-inner"
              />
              <Search
                size={18}
                className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
              />
            </div>
            <button
              type="submit"
              className="px-6 py-3.5 bg-red-600 hover:bg-red-700 text-white rounded-2xl font-montserrat font-bold text-sm transition-all shadow-md active:scale-95 cursor-pointer whitespace-nowrap"
            >
              Знайти
            </button>
          </form>

          {/* Garage trigger button */}
          <button
            onClick={() => setIsGarageOpen(true)}
            className="flex items-center justify-center gap-2.5 px-5 py-3.5 bg-gray-900 hover:bg-black text-white rounded-2xl font-montserrat font-bold text-sm transition-all shadow-sm active:scale-95 cursor-pointer whitespace-nowrap"
          >
            <Car size={18} className="text-tesla-red" />
            {activeCar ? `Гараж: ${activeCar.model}` : 'Додати авто в гараж'}
          </button>
        </div>

        {/* Active car notification */}
        {activeCar && (
          <div className="pt-3 border-t border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-manrope text-gray-600">
            <div className="flex items-center gap-2 text-emerald-700 font-semibold">
              <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
              <span>
                Активне авто: <strong>Tesla {activeCar.model} ({activeCar.year})</strong> - {activeCar.generation}
              </span>
            </div>
            <button
              onClick={() => setIsGarageOpen(true)}
              className="inline-flex min-h-[44px] items-center justify-center px-2 -my-[14px] text-xs text-tesla-red hover:underline font-bold font-montserrat text-left sm:text-right"
            >
              Змінити авто
            </button>
          </div>
        )}
      </div>

      {/* КРОК 1: вибір автомобіля. Поки авто не обрано - більше нічого не показуємо.
          Вигляд карток - той самий, що й на головній каталогу (великі фото). */}
      {!selectedModel && !activeSearch && (
        <div className="mb-10 sm:mb-12">
          <h2 className="font-montserrat font-black text-2xl sm:text-3xl md:text-4xl text-center text-tesla-dark mb-3">
            Оберіть модель вашого Tesla
          </h2>
          <p className="text-sm text-gray-500 font-manrope mb-6 max-w-2xl mx-auto text-center">
            Схеми вузлів (EPC) відрізняються для кожної моделі та покоління. Оберіть своє авто  - 
            і ми покажемо лише сумісні вузли та деталі.
          </p>

          {/* Авто з гаража - підказка, а не нав'язаний вибір: можна дивитись будь-яку модель */}
          {activeCar && (() => {
            const garageOption = resolveOption(modelOptions, activeCar.model, activeCar.generation);
            if (!garageOption) return null;
            return (
              <div className="mb-8 mx-auto max-w-2xl flex flex-col sm:flex-row items-center justify-center gap-3 p-3 rounded-2xl bg-white border border-gray-200 shadow-sm">
                <span className="inline-flex items-center gap-2 text-xs font-manrope text-gray-600">
                  <Car size={16} className="text-tesla-red shrink-0" />
                  Ваше авто з гаража: <strong className="font-montserrat text-gray-900">Tesla {activeCar.model}{activeCar.year ? ` (${activeCar.year})` : ''}</strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    goToStep({
                      model: garageOption.category,
                      generation: null,
                      section: null,
                      subsystem: null,
                      all: null,
                    })
                  }
                  className="px-4 py-2 rounded-xl bg-tesla-red hover:bg-red-700 text-white text-xs font-montserrat font-bold transition-colors cursor-pointer shrink-0 active:scale-95"
                >
                  Показати схеми для нього
                </button>
              </div>
            );
          })()}

          {modelOptions.length === 0 ? (
            <div className="py-10 text-center text-gray-400 font-manrope text-sm">
              Завантаження моделей...
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {carOptions.map((o) => (
                <button
                  key={o.category}
                  onClick={() =>
                    goToStep({
                      model: o.category,
                      generation: null,
                      section: null,
                      subsystem: null,
                      all: null,
                    })
                  }
                  className="group relative h-44 sm:h-48 md:h-52 lg:h-56 rounded-xl md:rounded-2xl border border-black/5 overflow-hidden cursor-pointer shadow-md hover:shadow-xl transition-shadow duration-300 ease-out active:scale-[0.98] text-left"
                  style={{ WebkitTapHighlightColor: 'transparent' }}
                >
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-black/10 group-hover:via-black/30 transition-all duration-300 z-10" />
                  {o.image ? (
                    <img
                      src={mediaUrl(o.image)}
                      srcSet={
                        /\.webp$/i.test(o.image)
                          ? `${mediaUrl(o.image).replace(/\.webp$/i, '-480.webp')} 480w, ` +
                            `${mediaUrl(o.image).replace(/\.webp$/i, '-720.webp')} 720w, ` +
                            `${mediaUrl(o.image)} 900w`
                          : undefined
                      }
                      sizes="(min-width: 1024px) 33vw, 100vw"
                      alt={o.category}
                      width={400}
                      height={300}
                      loading="lazy"
                      className="absolute inset-0 w-full h-full object-cover transform transition-transform duration-500 ease-out"
                    />
                  ) : (
                    <div className="absolute inset-0 bg-gradient-to-br from-gray-900 via-gray-800 to-gray-700 flex items-center justify-center">
                      <Car size={72} className="text-white/15" />
                    </div>
                  )}

                  {/* Кількість схем - як бейдж у куті, щоб не заважав фото */}
                  <div className="absolute top-4 right-4 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/95 backdrop-blur-sm text-xs font-montserrat font-bold text-gray-900 shadow-sm">
                    <Layers size={12} className="text-tesla-red" />
                    <span>
                      {o.schematics_count > 0
                        ? `${o.schematics_count} ${pluralSchemes(o.schematics_count)}`
                        : 'схем ще немає'}
                    </span>
                  </div>

                  <div className="absolute bottom-0 left-0 p-6 z-20 text-white w-full">
                    <h3 className="text-xl md:text-2xl font-bold mb-1 group-hover:translate-x-0.5 transition-transform duration-200">
                      {o.category}
                    </h3>
                    <div className="flex items-center gap-2 text-sm font-semibold text-gray-200 group-hover:text-white transition-colors">
                      <span>Переглянути схеми</span>
                      <ArrowRight
                        size={16}
                        className="transition-transform duration-300 group-hover:translate-x-1.5"
                      />
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Шлях до схеми - як у каталозі: авто › розділ › підсистема */}
      {(selectedModel || activeSearch) && (
        <div id="schemes-path-chips" className="flex flex-wrap items-center gap-2 mb-6 scroll-mt-[84px] sm:scroll-mt-[92px]">
          {selectedModel ? (
            <>
              {/* Великий клікабельний чип: на телефоні по ньому легко влучити,
                  а веде він на самий початок - до вибору автомобіля */}
              <button
                type="button"
                onClick={() =>
                  // Повертає на початок шляху ДЛЯ ЦЬОГО Ж АВТО (до вибору розділу),
                  // а не до загального списку машин - авто змінюється окремим
                  // посиланням «Змінити авто».
                  goToStep({ section: null, subsystem: null, all: null })
                }
                title="Перейти до розділів цього авто"
                className="group inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-white border border-gray-200 shadow-2xs hover:border-tesla-red/60 hover:text-tesla-red hover:bg-red-50/40 transition-colors cursor-pointer"
              >
                <Car size={16} className="text-tesla-red flex-shrink-0" />
                <span className="font-montserrat font-bold text-sm text-gray-900 group-hover:text-tesla-red transition-colors">
                  {`Tesla ${selectedModel}`}
                </span>
                <ChevronRight
                  size={14}
                  className="text-gray-300 group-hover:text-tesla-red group-hover:translate-x-0.5 transition-all"
                />
              </button>

              {(selectedTreePath.length > 0
                ? selectedTreePath.map((node) => ({ id: node.id, name: node.name }))
                : legacyPathNames.map((name) => ({ id: 0, name }))
              ).map((node, index, arr) => (
                <React.Fragment key={`${node.id}-${node.name}-${index}`}>
                  <ChevronRight size={14} className="text-gray-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => {
                      if (index === arr.length - 1) {
                        if (selectedPathIds.length) {
                          goToStep({ nodeall: null, all: null });
                        }
                        return;
                      }
                      if (selectedPathIds.length) {
                        goToStep({
                          path: selectedPathIds.slice(0, index + 1).join(','),
                          nodeall: null,
                          all: null,
                        });
                      } else {
                        goToStep({
                          section: legacyPathNames[0] || null,
                          subsystem: null,
                          path: null,
                          nodeall: null,
                          all: null,
                        });
                        setLegacyPathNames(legacyPathNames.slice(0, 1));
                      }
                    }}
                    className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl border font-montserrat font-bold text-sm transition-colors cursor-pointer ${
                      index === arr.length - 1
                        ? 'bg-red-50 border-red-200 text-tesla-red'
                        : 'bg-white border-gray-200 text-gray-900 hover:border-tesla-red/60 hover:text-tesla-red hover:bg-red-50/40'
                    }`}
                  >
                    {node.name}
                  </button>
                </React.Fragment>
              ))}

              <button
                onClick={() => {
                  // дублюємо скидання у стані: якщо модель була вибрана не через URL,
                  // одного goToStep недостатньо
                  setSelectedModel('');
                  setSelectedGen(ALL_GENERATIONS);
                  setSelectedGenId(null);
                  setSelectedPathIds([]);
                  setLegacyPathNames([]);
                  setShowAllSchematics(false);
                  goToStep({
                    model: null,
                    generation: null,
                    section: null,
                    subsystem: null,
                    all: null,
                  });
                }}
                className="inline-flex min-h-[44px] items-center justify-center px-2 text-xs font-bold font-montserrat text-tesla-red hover:underline cursor-pointer ml-1"
              >
                Змінити авто
              </button>
            </>
          ) : (
            <>
              <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-white border border-gray-200 shadow-2xs">
                <Search size={16} className="text-tesla-red" />
                <span className="font-montserrat font-bold text-sm text-gray-900">
                  Пошук: «{activeSearch}»
                </span>
              </div>
              <button
                onClick={resetSearch}
                className="text-xs font-bold font-montserrat text-tesla-red hover:underline cursor-pointer"
              >
                Скинути пошук
              </button>
            </>
          )}
        </div>
      )}

      {/* КРОК 2: покоління (лише коли в категорії справді кілька варіантів) */}
      {availableGenerations.length > 0 && (
        <div className="mb-8">
          <div className="text-sm font-semibold text-gray-500 font-manrope mb-3">
            {generationChoices.length === 0
              ? '2. Оберіть розділ'
              : flatTree.length > 0
                ? '2. Оберіть покоління або розділ'
                : '2. Оберіть покоління'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            {[
              ...generationChoices.map(({ key: genKey, name: gen, node: choiceNode }) => {
                const genNode = choiceNode || generationNode(gen);
                return {
                  key: genKey,
                  isSelected: choiceNode?.node_id
                    ? selectedGenId
                      ? selectedGenId === choiceNode.node_id
                      : selectedGen === gen
                    : selectedGen === gen,
                  photo: genNode?.image,
                  count: genNode?.count || 0,
                  title: genNode?.name || generationLabel(gen),
                  years: (genNode?.code || '').trim(),
                  select: {
                    generation: gen,
                    gen_id: choiceNode?.node_id ? String(choiceNode.node_id) : null,
                    path: null as string | null,
                  },
                };
              }),
              // Розділи прямо в моделі - картками поруч із поколіннями, як в адмінці.
              ...flatTree
                .filter((node) => !isFallbackSubsystem(node.name))
                .map((node) => ({
                  key: `flat-${node.id}`,
                  isSelected: isFlatSelected && selectedPathIds[0] === node.id,
                  photo: node.image,
                  count: node.count || 0,
                  title: node.name,
                  years: '',
                  select: {
                    generation: FLAT_GENERATION,
                    gen_id: null as string | null,
                    path: String(node.id) as string | null,
                  },
                })),
            ].map(({ key: genKey, isSelected, photo, count, title, years, select }) => {
              // Як картка підкатегорії в каталозі: фото повністю (object-contain),
              // назва, роки й кількість схем.
              const cardImage = photo ? mediaUrl(photo) : '';
              const thumb = cardImage ? thumbUrl(cardImage) : '';
              return (
                <button
                  key={genKey}
                  aria-pressed={isSelected}
                  onClick={() =>
                    // Повторний клік по обраному поколінню - згортання: скидаємо
                    // саме покоління і всі кроки нижче. Наступне відкриття знову
                    // показує розділи закритими (правило «закрито на вході»).
                    isSelected
                      ? goToStep({ generation: null, gen_id: null, path: null, nodeall: null, section: null, subsystem: null, all: null })
                      : goToStep({
                          ...select,
                          nodeall: null,
                          section: null,
                          subsystem: null,
                          all: null,
                        })
                  }
                  className={`h-full bg-white rounded-xl shadow-xs border hover:shadow-md active:scale-[0.98] transition-shadow duration-200 ease-out cursor-pointer group overflow-hidden flex items-center p-3 sm:p-5 text-left select-none ${
                    isSelected ? 'border-tesla-red ring-2 ring-tesla-red' : 'border-gray-100 hover:border-gray-200'
                  }`}
                  style={{ WebkitTapHighlightColor: 'transparent' }}
                >
                  <div className="w-24 h-16 sm:w-40 sm:h-[90px] bg-white rounded-lg flex-shrink-0 overflow-hidden mr-3 sm:mr-5 flex items-center justify-center p-1">
                    {cardImage ? (
                      <img
                        src={thumb || cardImage}
                        srcSet={thumb ? `${thumb} 480w, ${cardImage} 1600w` : undefined}
                        sizes="(min-width: 640px) 160px, 96px"
                        alt={title}
                        width={300}
                        height={300}
                        loading="lazy"
                        // У фото, перенесених зі старого дерева схем, мініатюри -sm немає:
                        // прибираємо srcset, інакше браузер і далі бере неіснуючу.
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img.getAttribute('srcset') || img.getAttribute('src') !== cardImage) {
                            img.removeAttribute('srcset');
                            img.src = cardImage;
                          }
                        }}
                        className="max-w-full max-h-full w-auto h-auto object-contain"
                      />
                    ) : (
                      <Car className="w-8 h-8 sm:w-10 sm:h-10 text-gray-300" />
                    )}
                  </div>

                  <div className="flex-grow min-w-0">
                    <h3 className="font-bold text-sm sm:text-lg text-gray-900 group-hover:text-tesla-red transition-colors pr-2 leading-tight">
                      {title}
                    </h3>
                    {(years || count > 0) && (
                      <div className="flex flex-col items-start gap-1 sm:gap-1.5 mt-1 sm:mt-2">
                        {years && (
                          <span className="text-xs sm:text-sm text-gray-600 bg-gray-100 px-2 py-0.5 rounded whitespace-nowrap">
                            {years}
                          </span>
                        )}
                        {count > 0 && (
                          <span className="text-xs sm:text-sm text-tesla-red bg-red-50 px-2 py-0.5 rounded whitespace-nowrap">
                            {`${count} ${pluralSchemes(count)}`}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className={`flex-shrink-0 ml-2 transition-all duration-200 ${isSelected ? 'text-tesla-red' : 'text-gray-400 group-hover:text-tesla-red group-hover:translate-x-1'}`}>
                    {isSelected ? <Check className="w-5 h-5 sm:w-6 sm:h-6" /> : <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />}
                  </div>
                </button>
              );
            })}
          </div>
          {needsGeneration && (
            <p className="mt-3 text-xs sm:text-sm text-gray-500 font-manrope">
              {flatTree.length > 0
                ? 'Оберіть рік випуску або спільний розділ моделі.'
                : 'Оберіть рік випуску - покажемо схеми саме цього покоління.'}
            </p>
          )}
        </div>
      )}

      {/* Динамічні кроки дерева: будь-яка глибина категорій під поколінням */}
      {selectedModel && !activeSearch && !showAllSchematics && !needsGeneration &&
        !(selectedNode && nodeChildren.length === 0) && !showNodeAll && (
        <div className="mb-8">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
            <div className="flex items-center gap-3">
              {BackButton}
              <span className="text-sm font-semibold text-gray-500 font-manrope">
                {sectionStepNumber + selectedTreePath.length}.{' '}
                {selectedTreePath.length > 0 ? 'Оберіть підрозділ' : 'Оберіть розділ'}
              </span>
            </div>
            {tree.length > 0 && (
              <div className="flex items-center gap-3">
                {selectedNode && nodeChildren.length > 0 && (
                  <button
                    onClick={() => goToStep({ nodeall: '1', all: null })}
                    className="inline-flex min-h-[44px] items-center justify-center px-2 -my-[14px] text-xs font-bold font-montserrat text-tesla-red hover:underline cursor-pointer"
                  >
                    Усі схеми цього розділу
                  </button>
                )}
                {selectedTreePath.length === 0 && (
                  <button
                    onClick={() => goToStep({ all: '1' })}
                    className="inline-flex min-h-[44px] items-center justify-center px-2 -my-[14px] text-xs font-bold font-montserrat text-tesla-red hover:underline cursor-pointer"
                  >
                    Показати всі схеми
                  </button>
                )}
              </div>
            )}
          </div>

          {sectionsLoading && tree.length === 0 ? (
            <div className="bg-white rounded-3xl border border-gray-100 p-10 text-center">
              <div className="w-8 h-8 mx-auto mb-3 rounded-full border-4 border-gray-100 border-t-tesla-red animate-spin" />
              <p className="text-gray-400 font-manrope text-sm">Завантаження розділів…</p>
            </div>
          ) : (selectedNode ? nodeChildren : tree).length === 0 &&
            generationLevelSchematics.length === 0 &&
            modelLevelSchematics.length === 0 ? (
            <div className="bg-white rounded-3xl border border-gray-100 p-10 text-center">
              <Layers size={32} className="mx-auto text-gray-300 mb-3" />
              <p className="text-gray-400 font-manrope text-sm">Схем не знайдено.</p>
            </div>
          ) : (selectedNode ? nodeChildren : tree).length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
              {(selectedNode ? nodeChildren : tree)
                .filter((node) => !isFallbackSubsystem(node.name))
                .map((node) => {
                  const placement = resolvePhotoPlacement(node.photo_placement);
                  const isColumnPlacement =
                    placement === 'top' || placement === 'bottom' || placement === 'photo';
                  return (
                    <button
                      key={node.id}
                      onClick={() =>
                        goToStep({
                          path: [...selectedPathIds, node.id].join(','),
                          nodeall: null,
                          section: null,
                          subsystem: null,
                          all: null,
                        })
                      }
                      className={`group flex ${isColumnPlacement ? 'flex-col gap-3 sm:gap-4' : 'items-center gap-4 sm:gap-5'} p-4 sm:p-5 rounded-2xl border border-gray-200 bg-white text-left transition-colors duration-200 hover:border-tesla-red hover:shadow-lg active:scale-[0.98] cursor-pointer`}
                    >
                      {placement !== 'right' && placement !== 'bottom' && (
                        <NodePhotoBox src={node.image} alt={node.name} placement={placement} />
                      )}
                      <div className={`flex items-center justify-between gap-3 ${isColumnPlacement ? 'w-full' : 'flex-1'} min-w-0`}>
                        <div className="min-w-0">
                          <div className="font-montserrat font-black text-sm sm:text-base text-tesla-dark leading-tight uppercase">
                            {node.name}
                          </div>
                          {node.count > 0 && (
                            <span className="text-xs sm:text-sm text-tesla-red bg-red-50 px-2 py-0.5 rounded inline-block mt-1 sm:mt-2">
                              {`${node.count} ${pluralSchemes(node.count)}`}
                            </span>
                          )}
                        </div>
                        <div className="flex-shrink-0 ml-2 text-gray-400 group-hover:text-tesla-red group-hover:translate-x-1 transition-all">
                          <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />
                        </div>
                      </div>
                      {placement === 'right' && (
                        <NodePhotoBox src={node.image} alt={node.name} placement={placement} />
                      )}
                      {placement === 'bottom' && (
                        <NodePhotoBox src={node.image} alt={node.name} placement={placement} />
                      )}
                    </button>
                  );
                })}
            </div>
          )}
          {/* Схеми прямо на поколінні чи моделі (без розділу) - окремими картками. */}
          {!selectedNode && generationLevelSchematics.length > 0 && (
            <div className="mt-8">
              <div className="flex items-center gap-3 mb-3">
                <span className="text-sm font-semibold text-gray-500 font-manrope">Схеми покоління</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {generationLevelSchematics.map((s) => (
                <Link
                  key={s.id}
                  to={`/schemes/${s.id}`}
                  className="group bg-white rounded-3xl border border-gray-100 overflow-hidden shadow-xs hover:shadow-xl transition-shadow flex flex-col"
                >
                  <div className="relative h-52 bg-[#fbfbfb] p-6 flex items-center justify-center border-b border-gray-50">
                    {s.image_url ? (
                      <img src={getFullImageUrl(s.image_url)} alt={s.title} className="max-h-full max-w-full object-contain transition-transform group-hover:scale-105" />
                    ) : (
                      <Layers size={40} className="text-gray-300" />
                    )}
                    <div className="absolute top-4 right-4 bg-tesla-red text-white text-xs font-bold px-2.5 py-1 rounded-full font-montserrat flex items-center gap-1 shadow-sm">
                      <MapPin size={12} />
                      {s.hotspots_count || 0} точок
                    </div>
                  </div>
                  <div className="p-6">
                    <h3 className="font-montserrat font-bold text-gray-900 text-lg group-hover:text-tesla-red transition-colors line-clamp-1">{s.title}</h3>
                  </div>
                </Link>
                ))}
              </div>
            </div>
          )}
          {!selectedNode && modelLevelSchematics.length > 0 && (
            <div className="mt-8">
              <div className="flex items-center gap-3 mb-3">
                <span className="text-sm font-semibold text-gray-500 font-manrope">Схеми моделі</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {modelLevelSchematics.map((s) => (
                <Link
                  key={s.id}
                  to={`/schemes/${s.id}`}
                  className="group bg-white rounded-3xl border border-gray-100 overflow-hidden shadow-xs hover:shadow-xl transition-shadow flex flex-col"
                >
                  <div className="relative h-52 bg-[#fbfbfb] p-6 flex items-center justify-center border-b border-gray-50">
                    {s.image_url ? (
                      <img src={getFullImageUrl(s.image_url)} alt={s.title} className="max-h-full max-w-full object-contain transition-transform group-hover:scale-105" />
                    ) : (
                      <Layers size={40} className="text-gray-300" />
                    )}
                    <div className="absolute top-4 right-4 bg-tesla-red text-white text-xs font-bold px-2.5 py-1 rounded-full font-montserrat flex items-center gap-1 shadow-sm">
                      <MapPin size={12} />
                      {s.hotspots_count || 0} точок
                    </div>
                  </div>
                  <div className="p-6">
                    <h3 className="font-montserrat font-bold text-gray-900 text-lg group-hover:text-tesla-red transition-colors line-clamp-1">{s.title}</h3>
                  </div>
                </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Розділ уже є в URL, а дерево ще вантажиться (reload) */}
      {selectedModel && !activeSearch && !showAllSchematics &&
        (selectedPathIds.length > 0 || legacyPathNames.length > 0) &&
        tree.length === 0 && sectionsLoading && (
        <div className="bg-white rounded-3xl border border-gray-100 p-10 text-center">
          <div className="w-9 h-9 mx-auto rounded-full border-4 border-gray-100 border-t-tesla-red animate-spin" />
          <p className="text-gray-400 font-manrope text-sm mt-3">Завантаження розділів…</p>
        </div>
      )}

      {/* Список вузлів: показуємо лише коли обрано авто (або є пошук за номером) */}
      {(activeSearch || canShowSchemes) && (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold font-montserrat text-gray-900 flex items-center gap-2">
            {selectedModel && !activeSearch && BackButton}
            <Layers size={18} className="text-tesla-red" />
            Вузли та схеми
            {(!loading || schematics.length > 0) && (
              <span className="text-xs font-normal text-gray-400 font-manrope">
                ({schematics.length})
              </span>
            )}
          </h2>
        </div>

        {loading && schematics.length === 0 ? (
          <div className="py-20 text-center text-gray-400 font-manrope">
            Завантаження схем...
          </div>
        ) : schematics.length === 0 ? (
          <div className="py-20 text-center bg-white rounded-3xl border border-dashed border-gray-300 p-8">
            <Layers size={48} className="mx-auto text-gray-300 mb-3" />
            <h3 className="font-montserrat font-bold text-gray-700 text-lg">
              {activeSearch ? `За запитом «${activeSearch}» схем не знайдено` : 'Схем не знайдено'}
            </h3>
            <p className="text-gray-400 font-manrope text-sm mt-1 max-w-md mx-auto">
              {activeSearch
                ? 'Можливо, цю деталь ще не додано на схеми або номер вказано інакше. Спробуйте пошук у каталозі - там ті самі деталі з цінами.'
                : 'Спробуйте змінити фільтр моделі чи покоління або скиньте рядок пошуку.'}
            </p>
            {activeSearch ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Link
                  to={`/search?q=${encodeURIComponent(activeSearch)}`}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-tesla-red text-white rounded-xl text-xs font-montserrat font-bold cursor-pointer"
                >
                  <Search size={14} />
                  Шукати в каталозі
                </Link>
                <button
                  onClick={resetSearch}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-gray-100 text-gray-700 rounded-xl text-xs font-montserrat font-bold cursor-pointer hover:bg-gray-200 transition-colors"
                >
                  Скинути пошук
                </button>
              </div>
            ) : (
            <button
              onClick={() => {
                // Повертаємось до кроку вибору автомобіля
                resetSearch();
                setSelectedModel('');
                setSelectedGen(ALL_GENERATIONS);
                setSelectedGenId(null);
                setSelectedPathIds([]);
                setLegacyPathNames([]);
                setShowAllSchematics(false);
                goToStep({
                  q: null,
                  model: null,
                  generation: null,
                  section: null,
                  subsystem: null,
                  all: null,
                });
              }}
              className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 bg-tesla-red text-white rounded-xl text-xs font-montserrat font-bold cursor-pointer"
            >
              Обрати інше авто
            </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[...schematics].sort(compareSchematicListItems).map((s) => {
              // Знайшли схему за номером деталі - ведемо одразу на цю точку
              // і показуємо на картці, ЩО саме збіглося.
              const matched = s.matched_parts?.[0];
              const matchedCode = matched?.part_number || '';
              // generation зберігаємо разом із part=: без нього Highland-вузол
              // відкривався як базова схема без жодного пояснення.
              const schemeQuery = new URLSearchParams();
              if (matchedCode) schemeQuery.set('part', matchedCode);
              if (selectedGen && selectedGen !== ALL_GENERATIONS) {
                schemeQuery.set('generation', selectedGen);
                if (selectedGenId) schemeQuery.set('gen_id', String(selectedGenId));
              }
              const schemeUrl = `/schemes/${s.id}${
                schemeQuery.toString() ? `?${schemeQuery.toString()}` : ''
              }`;
              return (
              <Link
                key={s.id}
                to={schemeUrl}
                className="group bg-white rounded-3xl border border-gray-100 overflow-hidden shadow-xs hover:shadow-xl transition-shadow duration-300 flex flex-col cursor-pointer"
              >
                {/* Diagram Thumbnail */}
                <div className="relative h-52 bg-[#fbfbfb] p-6 flex items-center justify-center border-b border-gray-50 overflow-hidden">
                  {s.image_url ? (
                    <img
                      src={
                        /\.webp$/i.test(getFullImageUrl(s.image_url))
                          ? mediaUrl(getFullImageUrl(s.image_url)).replace(/\.webp$/i, '-480.webp')
                          : getFullImageUrl(s.image_url)
                      }
                      srcSet={
                        /\.webp$/i.test(getFullImageUrl(s.image_url))
                          ? `${mediaUrl(getFullImageUrl(s.image_url)).replace(/\.webp$/i, '-480.webp')} 480w, ` +
                            `${mediaUrl(getFullImageUrl(s.image_url)).replace(/\.webp$/i, '-720.webp')} 720w, ` +
                            `${mediaUrl(getFullImageUrl(s.image_url))} 1600w`
                          : undefined
                      }
                      sizes="(min-width: 768px) 400px, 90vw"
                      alt={s.title}
                      width={400}
                      height={400}
                      decoding="async"
                      loading="lazy"
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.removeAttribute('srcset');
                        img.src = getFullImageUrl(s.image_url);
                      }}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <Layers size={40} className="text-gray-300" />
                  )}
                  <div className="absolute top-4 right-4 bg-tesla-red text-white text-xs font-bold px-2.5 py-1 rounded-full font-montserrat flex items-center gap-1 shadow-sm">
                    <MapPin size={12} />
                    {s.hotspots_count} точок
                  </div>
                </div>

                {/* Details */}
                <div className="p-6 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-800 text-xs font-montserrat font-bold">
                        {s.model}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full bg-red-50 text-tesla-red text-xs font-manrope font-semibold">
                        {s.generation}
                      </span>
                    </div>

                    <h3 className="font-montserrat font-bold text-gray-900 text-lg group-hover:text-tesla-red transition-colors mb-1.5 line-clamp-1">
                      {s.title}
                    </h3>

                    <p className="text-xs text-gray-500 font-manrope line-clamp-1">
                      {s.section} • {s.subsystem}
                    </p>

                    {matched && (
                      <div className="mt-3 flex items-start gap-2 bg-red-50/70 border border-red-100 rounded-xl px-3 py-2">
                        <MapPin size={14} className="text-tesla-red mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="font-montserrat font-bold text-tesla-red text-xs truncate">
                            {matchedCode || `Точка ${matched.number}`}
                          </div>
                          <div className="font-manrope text-xs text-gray-600 line-clamp-1">
                            {matched.name}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="mt-6 pt-4 border-t border-gray-100 flex items-center justify-between text-xs font-montserrat font-bold text-tesla-red group-hover:translate-x-0.5 transition-transform">
                    <span>{matched ? 'Показати на схемі' : 'Переглянути схему'}</span>
                    <ArrowRight size={16} />
                  </div>
                </div>
              </Link>
              );
            })}
          </div>
        )}
      </div>
      )}

      {/* Деталі вузла з каталогу - той самий вузол, ті самі товари */}
      {subsystemCatalog && subsystemParts.length > 0 && (
        <div className="mt-10 pt-8 border-t border-gray-200">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-lg font-bold font-montserrat text-gray-900 flex items-center gap-2">
                <Package size={18} className="text-tesla-red" />
                Деталі вузла «{subsystemCatalog.name}»
                <span className="text-xs font-normal text-gray-400 font-manrope">
                  ({subsystemParts.length})
                </span>
              </h2>
              <p className="text-xs text-gray-500 font-manrope mt-1">
                Ті самі деталі, що й у каталозі - можна купити навіть без схеми.
              </p>
            </div>
            {subsystemCatalog.id ? (
            <Link
              to={`/category/${slugify(selectedModel)}/sub/${subsystemCatalog.id}`}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-gray-100 hover:bg-red-50 hover:text-tesla-red text-gray-700 rounded-xl text-xs font-montserrat font-bold transition-colors"
            >
              Усі деталі розділу
              <ArrowRight size={13} />
            </Link>) : null}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {subsystemParts.map((item) => (
              <Link
                key={item.id}
                to={`/product/${item.slug || item.id}`}
                state={selectedModel ? { browseModel: selectedModel } : undefined}
                className="group bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-xs hover:shadow-lg transition-shadow duration-300"
              >
                <div className="h-28 bg-[#fbfbfb] p-3 flex items-center justify-center border-b border-gray-50">
                  {item.image ? (
                    <img
                      src={item.image}
                      alt={item.name}
                      width={300}
                      height={300}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <Package size={28} className="text-gray-300" />
                  )}
                </div>
                <div className="p-3">
                  <div className="text-xs text-gray-400 font-mono truncate">
                    {item.detail_number || item.id}
                  </div>
                  <div className="font-montserrat font-bold text-xs text-gray-900 leading-tight line-clamp-2 mt-1 group-hover:text-tesla-red transition-colors">
                    {item.name}
                  </div>
                  <div className="mt-2 font-montserrat font-black text-sm text-gray-900">
                    {item.inStock ? formatCurrency(item.priceUAH, Currency.UAH) : 'Немає в наявності'}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Garage Modal */}
      <GarageModal
        isOpen={isGarageOpen}
        onClose={() => setIsGarageOpen(false)}
        onCarSaved={(car) => {
          setActiveCar(car);
          // Мапимо авто з гаража на категорію каталогу (напр. Model 3 + Highland
          // → «Model 3 Highland»), щоб одразу показати правильні схеми
          const option = car ? resolveOption(modelOptions, car.model, car.generation) : null;
          if (option) {
            goToStep({
              model: option.category,
              generation: null,
              section: null,
              subsystem: null,
              all: null,
            });
          }
        }}
      />
    </div>
    </>
  );
};
