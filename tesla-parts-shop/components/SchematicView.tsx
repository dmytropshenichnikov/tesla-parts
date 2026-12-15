import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ShoppingCart,
  CheckCircle2,
  AlertCircle,
  Share2,
  ZoomIn,
  ZoomOut,
  ShieldCheck,
  PackageCheck,
  Layers,
  ArrowLeft,
  ExternalLink,
  Plus,
  Minus,
  RotateCcw,
  Maximize2,
  Info,
  X
} from 'lucide-react';
import { api } from '../services/api';
import { Schematic, SchematicHotspot, HotspotVariant, Currency, Product, SavedCar, SchematicSubsystem } from '../types';
import { formatCurrency } from '../utils/currency';
import { mediaUrl } from '../utils/media';
import { catalogGenerationKey, isBaseGeneration } from '../utils/schematicGeneration';
import SeoHead from './SeoHead';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000';

interface SchematicViewProps {
  currency: Currency;
  uahPerUsd: number;
  onAddToCart: (product: Product) => void;
}

/** «1499151-00-C» → «149915100c»: порівняння номерів без розділювачів. */
const compactCode = (value?: string) =>
  (value || '').toLowerCase().replace(/[^0-9a-zа-яіїєґ]/g, '');

const VARIANT_CODE_RE = /^([0-9A-Za-z]+(?:-[0-9A-Za-z]+)*)\s+-\s+/;
const variantCode = (name?: string): string => {
  const match = (name || '').trim().match(VARIANT_CODE_RE);
  return match ? match[1] : '';
};

// Для порівняння варіантів ширше: «КОД- назва», «КОД1, КОД2 - назва».
const VARIANT_CODES_RE = /^([0-9A-Za-z]+(?:-[0-9A-Za-z]+)*(?:\s*,\s*[0-9A-Za-z]+(?:-[0-9A-Za-z]+)*)*)\s*-\s+/;

/** Варіанти точки мають різні коди (різні деталі на одній позиції). */
const hasDistinctVariantCodes = (hotspot: SchematicHotspot): boolean => {
  const codes = new Set(
    (hotspot.variants || [])
      .map((variant) => compactCode(((variant.name || '').trim().match(VARIANT_CODES_RE) || [])[1]))
      .filter(Boolean)
  );
  return codes.size > 1;
};

/**
 * Код точки для показу на вітрині: власний `part_number`, а якщо він порожній -
 * префікс «код -» з назви першого варіанта (у схемі 174 коди точок 1 і 12
 * живуть тільки там). Немає ні того, ні іншого - порожній рядок, і рендер
 * рядок коду тоді просто не показує (без порожніх «null»-заглушок).
 */
const hotspotDisplayCode = (hotspot: SchematicHotspot): string => {
  const own = (hotspot.part_number || '').trim();
  if (own) return own;
  // Різні коди у варіантів - спільного коду точки немає: код першого варіанта
  // в заголовку вводив би в оману (кожен варіант показує свій код сам).
  if (hasDistinctVariantCodes(hotspot)) return '';
  return variantCode(hotspot.variants?.[0]?.name);
};

/**
 * Підпис варіанта без дублів із заголовком картки точки.
 * Імʼя товару в каталозі зазвичай має вигляд «код - назва Tesla Model 3, Highland...»,
 * а код і назва точки вже показані над списком варіантів - повторювати їх у кожному
 * рядку не треба. Сегменти через кому (модель/покоління) дедуплікуємо зі збереженням
 * порядку. Дані не чіпаємо - лише рендер.
 */
const variantDisplayName = (hotspot: SchematicHotspot, variant: HotspotVariant): string => {
  const original = (variant.name || '').trim();
  if (!original) return original;
  // Різні деталі на одній точці: повна назва товару з його кодом, інакше
  // після вирізання коду й назви точки лишалось лише «Tesla Model 3».
  if (hasDistinctVariantCodes(hotspot)) return original;
  let label = original;
  const partNumber = hotspotDisplayCode(hotspot);
  if (partNumber) {
    const prefix = `${partNumber} - `;
    if (label.toLowerCase().startsWith(prefix.toLowerCase())) {
      label = label.slice(prefix.length).trim();
    }
  }
  const hotspotName = (hotspot.name || '').trim();
  if (hotspotName) {
    const idx = label.toLowerCase().indexOf(hotspotName.toLowerCase());
    if (idx >= 0) {
      label = (label.slice(0, idx) + label.slice(idx + hotspotName.length)).trim();
      label = label.replace(/^\s*-\s*/, '').replace(/\s{2,}/g, ' ');
    }
  }
  const seen = new Set<string>();
  const segments = label
    .split(',')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .filter((segment) => {
      const key = segment.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  label = segments.join(', ');
  return label || original;
};

/** Чи належить точка схеми запиту з пошуку (парт-номер / назва / варіант). */
const hotspotMatchesPart = (hotspot: SchematicHotspot, term: string): boolean => {
  if (!term) return false;
  const low = term.toLowerCase();
  const compact = compactCode(term);
  const values = [
    hotspotDisplayCode(hotspot),
    hotspot.name || '',
    ...(hotspot.variants || []).map((variant) => variant.name || ''),
  ];
  return values.some((value) => {
    if (!value) return false;
    return (
      value.toLowerCase().includes(low) ||
      (compact.length >= 3 && compactCode(value).includes(compact))
    );
  });
};

/**
 * Нормалізація rotation_deg від бекенду: лише чверті обороту 0/90/180/270
 * (-90 еквівалентне 270). Відсутність поля або інше значення - 0 (без повороту),
 * щоб старі схеми рендерилися піксель-в-піксель як зараз.
 */
const normalizeRotationDeg = (value?: number | null): 0 | 90 | 180 | 270 => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const normalized = ((Math.round(value) % 360) + 360) % 360;
  return normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
};

export const SchematicView: React.FC<SchematicViewProps> = ({
  currency,
  uahPerUsd,
  onAddToCart
}) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // Парт-номер, за яким прийшли з пошуку (`/schemes/36?part=110681800A`)  - 
  // щоб одразу підсвітити саме цю деталь, а не змушувати шукати її очима.
  const [searchParams] = useSearchParams();
  const partParam = (searchParams.get('part') || '').trim();
  // Покоління, з яким прийшли зі схеми-каталогу (`/schemes/94?generation=Highland`).
  // Без нього схема Highland-вузла виглядала б як базова «Model 3 Стандартна».
  const generationParam = (searchParams.get('generation') || '').trim();
  const [schematic, setSchematic] = useState<Schematic | null>(null);
  // Сусідні підсистеми того самого розділу - щоб перемкнутись на «ЗАХИСТИ ЗАДНІ»
  // одним кліком прямо зі схеми, не повертаючись у список.
  const [siblingSubsystems, setSiblingSubsystems] = useState<SchematicSubsystem[]>([]);
  // Товари підсистеми - запасний список для схем, у яких інтерактивні точки
  // ще не розставлені (напр. усі схеми Model X): без нього сторінка показувала
  // картинку, підказку про неіснуючі номери та порожню колонку деталей.
  const [subsystemProducts, setSubsystemProducts] = useState<Product[]>([]);
  // Вузли розділу, для яких у поколінні контексту є ВЛАСНА схема. Решта
  // показується базовою - біля таких назв ставимо стриманий бейдж «базова».
  // null = ще не знаємо (не показуємо бейджів), [] = власних немає.
  const [ownGenSubsystems, setOwnGenSubsystems] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Покоління контексту: з URL, інакше - власне покоління схеми. Для Highland
  // власних схем мало, тому більшість вузлів відкривається в базовій схемі.
  const contextGen = generationParam || schematic?.generation || '';

  // Active highlighted hotspot pin / part
  const [activeHotspotId, setActiveHotspotId] = useState<number | null>(null);

  // --- Зум креслення (як в оригінальному каталозі Tesla) ---
  const MIN_ZOOM = 1;
  const MAX_ZOOM = 8;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [toolbarHidden, setToolbarHidden] = useState(true); // за замовчуванням панель масштабу згорнута в кнопку-лупу

  /**
   * Полноекранний режим схеми з РЕАЛІЗАЦІЄЮ через CSS (fixed-оверлей), а не через
   * Fullscreen API: на мобільних Safari/iOS `element.requestFullscreen()` не
   * підтримується взагалі (там він є лише для <video>), тому кнопка «на весь
   * екран» там нічого не робила. Той самий DOM-вузол просто фіксується на весь
   * в'юпорт - масштаб, пан і точки деталей працюють далі без перестворення.
   */
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [expanded]);

  // Роздільність самого файлу та ширина, у якій він показаний при 100%:
  // співвідношення = межа, до якої збільшення лишається різким (1 піксель = 1 піксель)
  const [naturalWidth, setNaturalWidth] = useState(0);
  const [naturalHeight, setNaturalHeight] = useState(0);
  const [baseWidth, setBaseWidth] = useState(0);
  // Поворот полотна схеми (rotation_deg з API). 0 = поточна поведінка без змін.
  const rotationDeg = normalizeRotationDeg(schematic?.rotation_deg);
  const isQuarterTurn = rotationDeg === 90 || rotationDeg === 270;
  // Ефективні пропорції картинки для розмірів повернутого контейнера:
  // значення з API, а якщо їх немає - природний розмір після завантаження.
  const effectiveImageWidth = schematic?.image_width || naturalWidth || 0;
  const effectiveImageHeight = schematic?.image_height || naturalHeight || 0;
  const hasEffectiveImageDims = effectiveImageWidth > 0 && effectiveImageHeight > 0;
  const crispLimit = naturalWidth && baseWidth ? naturalWidth / baseWidth : 2;
  const overCrisp = zoom > crispLimit + 0.02;
  const dragRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  /** Не даємо витягнути креслення за межі кадру */
  const clampPan = (next: { x: number; y: number }, z: number) => {
    const el = frameRef.current;
    const w = el?.clientWidth || 600;
    const h = el?.clientHeight || 400;
    const maxX = ((z - 1) * w) / 2;
    // При 90/270 видима висота повернутого полотна - ширина кадру на
    // співвідношення сторін оригіналу; у звичайному режимі це рівно h,
    // тому формула нижче збігається з попередньою ((z-1)*h/2).
    const visualH =
      isQuarterTurn && hasEffectiveImageDims
        ? w * (effectiveImageWidth / effectiveImageHeight)
        : h;
    const maxY = Math.max(0, (z * visualH - h) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
  };

  const applyZoom = (nextZoom: number) => {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    if (z <= 1) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    setZoom(z);
    setPan((prev) => clampPan(prev, z));
  };

  const zoomIn = () => applyZoom(zoom * 1.5);
  const zoomOut = () => applyZoom(zoom / 1.5);
  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Коліщатко / пінч: на 1x не чіпаємо - сторінка гортається як звично
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && zoom <= 1) return;
      e.preventDefault();
      applyZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const onPanStart = (e: React.PointerEvent) => {
    if (zoom <= 1) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
  };

  const onPanMove = (e: React.PointerEvent) => {
    const st = dragRef.current;
    if (!st.active) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (!st.moved && Math.hypot(dx, dy) > 4) st.moved = true;
    if (st.moved) setPan(clampPan({ x: st.originX + dx, y: st.originY + dy }, zoom));
  };

  const onPanEnd = () => {
    const st = dragRef.current;
    st.active = false;
    window.setTimeout(() => {
      st.moved = false;
    }, 0);
  };

  const suppressClickAfterPan = (e: React.MouseEvent) => {
    if (dragRef.current.moved) {
      e.stopPropagation();
      e.preventDefault();
    }
  };
  // «1 деталь / 2 деталі / 5 деталей»
  const pluralParts = (n: number) => {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return `${n} деталь`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} деталі`;
    return `${n} деталей`;
  };

  // Наведення працює в обидва боки: навів на номер на схемі - підсвітилась
  // деталь у списку; навів на деталь у списку - підсвітився номер на схемі.
  // Наведення зберігаємо КЛЮЧЕМ ГРУПИ (номер деталі на схемі), а не id точки:
  // однакова деталь може стояти на кількох позиціях під одним номером.
  const [hoveredGroupKey, setHoveredGroupKey] = useState<string | null>(null);

  // Деталі з ОДНАКОВИМ номером на схемі - це одна позиція (кронштейн під
  // номером 7 стоїть у двох місцях), тому в списку показуємо їх одним рядком.
  const hotspotGroups = useMemo(() => {
    const list = schematic?.hotspots || [];
    const map = new Map<string, {
      key: string;
      number: number;
      hotspots: SchematicHotspot[];
      lead: SchematicHotspot;
      variants: HotspotVariant[];
    }>();

    list.forEach((h) => {
      const key = `n${h.number}`;
      const existing = map.get(key);
      if (existing) {
        existing.hotspots.push(h);
        (h.variants || []).forEach((v) => {
          const signature = v.product_id || v.name;
          if (!existing.variants.some((x) => (x.product_id || x.name) === signature)) {
            existing.variants.push(v);
          }
        });
        return;
      }
      map.set(key, {
        key,
        number: h.number,
        hotspots: [h],
        lead: h,
        variants: [...(h.variants || [])],
      });
    });

    return Array.from(map.values()).sort((a, b) => a.number - b.number);
  }, [schematic]);

  const groupKeyByHotspotId = useMemo(() => {
    const map: Record<number, string> = {};
    hotspotGroups.forEach((group) => {
      group.hotspots.forEach((h) => {
        map[h.id] = group.key;
      });
    });
    return map;
  }, [hotspotGroups]);

  const activeGroupKey =
    activeHotspotId !== null ? groupKeyByHotspotId[activeHotspotId] ?? null : null;


  // Collapsed / Expanded state for variants (map of hotspot.id -> boolean)
  const [expandedVariants, setExpandedVariants] = useState<Record<number, boolean>>({});
  // Групи, в яких є хоча б одна розкрита точка: вони лишаються обраними
  // (червоне обведення) разом, а не по одній.
  const selectedGroupKeys = useMemo(() => {
    const set = new Set<string>();
    hotspotGroups.forEach((group) => {
      if (group.hotspots.some((h) => expandedVariants[h.id])) set.add(group.key);
    });
    return set;
  }, [hotspotGroups, expandedVariants]);
  const isGroupSelected = (groupKey: string) =>
    selectedGroupKeys.has(groupKey) || activeGroupKey === groupKey;

  // Added to cart feedback message
  const [addedToast, setAddedToast] = useState<string | null>(null);

  // Active garage car
  const [activeCar, setActiveCar] = useState<SavedCar | null>(null);

  // Refs for auto-scrolling
  const partRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (id) {
      loadSchematic(parseInt(id));
    }
    loadActiveCar();
  }, [id]);

  const loadActiveCar = () => {
    try {
      const saved = localStorage.getItem('tesla_garage_active_car');
      if (saved) {
        setActiveCar(JSON.parse(saved));
      }
    } catch (e) {
      console.error(e);
    }
  };

  const loadSchematic = async (schematicId: number) => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.getSchematic(schematicId);
      // Єдине джерело ціни товару - його картка в каталозі. Вбудована ціна
      // варіанта могла застаріти з моменту привʼязки до схеми, тож
      // підтягуємо свіжу ціну для кожного привʼязаного товару.
      const linkedIds = Array.from(
        new Set(
          (data.hotspots || []).flatMap((h) => [
            ...((h.variants || []).map((v) => v.product_id).filter(Boolean) as string[]),
            ...(h.product_id ? [String(h.product_id)] : []),
          ])
        )
      );
      if (linkedIds.length > 0) {
        const fresh = new Map<string, Product>();
        await Promise.all(
          linkedIds.map(async (pid) => {
            try {
              fresh.set(pid, await api.getProduct(pid));
            } catch {
              // Лишаємо вбудовану ціну - краще за порожнечу
            }
          })
        );
        if (fresh.size > 0) {
          (data.hotspots || []).forEach((h) => {
            (h.variants || []).forEach((v) => {
              const f = v.product_id ? fresh.get(String(v.product_id)) : undefined;
              if (f) {
                v.priceUAH = f.priceUAH;
                if (f.priceUSD) v.priceUSD = f.priceUSD;
              }
            });
            const legacyFresh = h.product_id
              ? fresh.get(String(h.product_id))
              : h.product?.id
                ? fresh.get(String(h.product.id))
                : undefined;
            if (legacyFresh && h.product) {
              h.product.priceUAH = legacyFresh.priceUAH;
              if (legacyFresh.priceUSD) h.product.priceUSD = legacyFresh.priceUSD;
            }
          });
        }
      }
      setSchematic(data);
      // Жодну точку не вибираємо й не розкриваємо автоматично: усе біле, поки
      // користувач сам не натисне номер або «Обрати» (клієнт просив саме так).
      setActiveHotspotId(null);
      setExpandedVariants({});
    } catch (err: any) {
      setError(err.message || 'Помилка завантаження схеми');
    } finally {
      setLoading(false);
    }
  };

  // Сусідні підсистеми розділу цієї схеми: дають перемкнутись на інший вузол
  // («ЗАХИСТИ ЗАДНІ») одним кліком, не виходячи зі схеми.
  useEffect(() => {
    if (!schematic?.model || !schematic?.section) {
      setSiblingSubsystems([]);
      return;
    }
    let cancelled = false;
    api
      .getSchematicSections({
        model: schematic.model,
        generation: contextGen || undefined,
      })
      .then((list) => {
        if (cancelled) return;
        const group = list.find((g) => g.section === schematic.section);
        setSiblingSubsystems(group?.subsystems || []);
      })
      .catch(() => {
        if (!cancelled) setSiblingSubsystems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [schematic?.model, schematic?.section, contextGen]);

  // Власні схеми обраного покоління: за назвами підсистем розуміємо, де базова
  // схема - і кажемо про це в перемикачі вузлів, не вдаючи «Highland» скрізь.
  useEffect(() => {
    if (!schematic?.model || !contextGen || isBaseGeneration(contextGen)) {
      setOwnGenSubsystems(null);
      return;
    }
    let cancelled = false;
    api
      .getSchematics({ model: schematic.model, generation: contextGen })
      .then((list) => {
        if (!cancelled) {
          setOwnGenSubsystems(
            list
              .filter((item) => !isBaseGeneration(item.generation))
              .map((item) => (item.subsystem || '').trim().toLowerCase())
          );
        }
      })
      .catch(() => {
        if (!cancelled) setOwnGenSubsystems(null);
      });
    return () => {
      cancelled = true;
    };
  }, [schematic?.model, contextGen]);

  // Схемі без жодної точки підтягуємо товари її підсистеми - інакше на сторінці
  // лишається лише картинка креслення без жодного способу перейти до деталей.
  useEffect(() => {
    setSubsystemProducts([]);
    if (!schematic || (schematic.hotspots?.length || 0) > 0) return;
    if (!schematic.subsystem) return;
    let cancelled = false;
    api
      .getSubcategoryForSubsystem({
        model: schematic.model,
        subsystem: schematic.subsystem,
      })
      .then((res) => {
        if (!cancelled) setSubsystemProducts(res.products || []);
      })
      .catch(() => {
        if (!cancelled) setSubsystemProducts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [schematic?.id]);

  // Прийшли з пошуку за номером деталі (`?part=…`) - одразу розкриваємо й
  // підсвічуємо саме цю точку та прокручуємо до неї список.
  useEffect(() => {
    if (!partParam || !schematic) return;
    const target = schematic.hotspots.find((hotspot) =>
      hotspotMatchesPart(hotspot, partParam)
    );
    if (!target) return;
    setActiveHotspotId(target.id);
    setExpandedVariants((prev) => ({ ...prev, [target.id]: true }));
    const timer = window.setTimeout(() => {
      partRefs.current[target.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [partParam, schematic]);

  const handleSelectHotspot = (hotspot: SchematicHotspot) => {
    // Клік по номеру перемикає: розкрити ↔ згорнути. Раніше список лише
    // розкривався, і згорнути його було нічим.
    const willExpand = !expandedVariants[hotspot.id];
    setExpandedVariants(prev => ({ ...prev, [hotspot.id]: !prev[hotspot.id] }));
    // Розкриваємо - позначаємо деталь; згортаємо - позначку знімаємо
    setActiveHotspotId((prev) => (willExpand ? hotspot.id : prev === hotspot.id ? null : prev));

    // Прокручуємо до картки лише коли розкриваємо
    if (willExpand && !expanded) {
      const gk = groupKeyByHotspotId[hotspot.id];
      const lead = hotspotGroups.find((g) => g.key === gk)?.lead;
      const cardEl = partRefs.current[(lead ?? hotspot).id];
      if (cardEl) {
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  };

  /** Згорнути всі розкриті списки деталей - і зняти позначку вибору */
  const collapseAllVariants = () => {
    setExpandedVariants({});
    setActiveHotspotId(null);
  };

  const toggleVariants = (hotspotId: number) => {
    const willExpand = !expandedVariants[hotspotId];
    setExpandedVariants(prev => ({
      ...prev,
      [hotspotId]: !prev[hotspotId]
    }));
    // Згортаємо - прибираємо червону позначку з рядка
    setActiveHotspotId((prev) => (willExpand ? hotspotId : prev === hotspotId ? null : prev));
  };

  /** «1 варіант / 2 варіанти / 5 варіантів» */
  const pluralVariants = (n: number) => {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return 'варіант';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'варіанти';
    return 'варіантів';
  };

  /**
   * Позиція продається лише тоді, коли вона привʼязана до товару каталогу і той
   * є в наявності. Якщо деталь на схемі є, а товару в каталозі немає - показуємо
   * «Немає в наявності», без ціни й без кнопки «В кошик».
   */
  const isVariantAvailable = (hotspot: SchematicHotspot, variant?: HotspotVariant) => {
    // Привʼязка живе на конкретному варіанті - у кожного своя ціна й наявність.
    // Посилання на рівні ТОЧКИ - це застаріле поле (у нинішній адмінці його
    // вже не виставляють), тому воно має силу лише коли варіант у точки один.
    const variantCount = (hotspot.variants || []).length;
    const linkedProductId =
      variant?.product_id || (variantCount <= 1 ? hotspot.product_id : null);
    if (!linkedProductId) return false;
    if (!variant) return true;
    return variant.inStock !== false;
  };

  /**
   * Куди веде клік по деталі: картка товару в каталозі. Привʼязка та сама, що
   * для кошика - варіант має свій product_id, а посилання рівня точки діє лише
   * коли варіант один (у нинішній адмінці його вже не виставляють).
   */
  const productPathFor = (hotspot: SchematicHotspot, variant?: HotspotVariant) => {
    const variants = hotspot.variants || [];
    const variantCount = variants.length;
    // Для точки з одним варіантом беремо товар із самого варіанта: поле
    // `product_id` на рівні точки в нинішній адмінці вже не заповнюється, тож
    // без цього назва деталі лишалась би неклікабельною.
    const linkedProductId =
      variant?.product_id ||
      (variantCount <= 1 ? hotspot.product_id || variants[0]?.product_id || null : null);
    return linkedProductId ? `/product/${linkedProductId}` : null;
  };

  /**
   * Клік по точці на схемі: якщо точка веде в один товар - одразу карточка
   * товару; якщо варіантів кілька - вибираємо точку, щоб людина обрала варіант.
   */
  const pinTargetFor = (hotspot: SchematicHotspot): string | null => {
    const variants = hotspot.variants || [];
    if (variants.length === 1) return productPathFor(hotspot, variants[0]);
    return null;
  };

  // Тап-зона піна 44px, а сусідні точки бувають у ~18px одна від одної
  // (піни 1 і 12 схеми 174): хитбокси перекриваються, і клік по центру
  // однієї точки приймає верхня в DOM. Тому беремо найближчу до курсору
  // точку контейнера, а не обовʼязково ту, чию кнопку натиснули.
  const nearestHotspotAt = (
    clientX: number,
    clientY: number,
    container: HTMLElement
  ): SchematicHotspot | null => {
    const rect = container.getBoundingClientRect();
    let best: SchematicHotspot | null = null;
    let bestDist = Infinity;
    (schematic?.hotspots || []).forEach((item) => {
      const px = rect.left + (item.x / 100) * rect.width;
      const py = rect.top + (item.y / 100) * rect.height;
      const dist = Math.hypot(clientX - px, clientY - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = item;
      }
    });
    return best;
  };

  const handleAddToCart = (hotspot: SchematicHotspot, variant?: HotspotVariant) => {
    const rate = uahPerUsd > 0 ? uahPerUsd : 40;
    const priceUAH = variant ? variant.priceUAH : (hotspot.variants?.[0]?.priceUAH || 1000);
    const priceUSD = variant?.priceUSD || (priceUAH / rate);

    // Для варіанта, привʼязаного до каталогу, це вже конкретний товар: беремо
    // його назву й фото. Креслення лишається тільки як крайній варіант.
    const linkedToCatalog = Boolean(variant?.product_id || hotspot.product_id);
    const productImage = getFullImageUrl(
      variant?.image || hotspot.product?.image || ''
    );

    const cartProduct: Product = {
      id: variant?.product_id || hotspot.product_id || `schematic_${hotspot.id}_${variant?.name || 'default'}`,
      name: linkedToCatalog
        ? (variant?.name || hotspot.name)
        : `${hotspot.name}${variant ? ` (${variant.name})` : ''}`,
      category: `${schematic?.model || 'Tesla'}, Схеми запчастин`,
      priceUAH: priceUAH,
      priceUSD: priceUSD,
      image: productImage || getFullImageUrl(schematic?.image_url || ''),
      description: `Оригінальний парт-номер: ${hotspotDisplayCode(hotspot) || 'н/д'}. Вузол: ${schematic?.title || ''}`,
      inStock: variant?.inStock ?? true,
      detail_number: hotspotDisplayCode(hotspot) || variantCode(variant?.name) || undefined,
      part_type: hotspot.product?.part_type || variant?.type || 'original'
    };

    onAddToCart(cartProduct);

    setAddedToast(`"${cartProduct.name}" додано до кошика!`);
    setTimeout(() => setAddedToast(null), 3000);
  };

  const getFullImageUrl = (url: string) => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  };

  const convertPrice = (priceUAH: number) => {
    const rate = uahPerUsd > 0 ? uahPerUsd : 40;
    if (currency === Currency.USD) {
      return formatCurrency(priceUAH / rate, Currency.USD);
    }
    return formatCurrency(priceUAH, Currency.UAH);
  };

  if (loading) {
    return (
      <>
      <SeoHead
        title="Схема вузла Tesla | TeslaPartsCenter"
        description="Схема вузла Tesla: номери деталей і запчастини."
      />
      <div className="container mx-auto px-4 py-20 text-center max-w-7xl">
        <div className="text-gray-500 font-manrope">Завантаження схеми вузла...</div>
      </div>
      </>
    );
  }

  if (error || !schematic) {
    return (
      <>
      <SeoHead
        title="Схему не знайдено | TeslaPartsCenter"
        description="Запитувана схема не існує або була переміщена."
      />
      <div className="container mx-auto px-4 py-16 text-center max-w-2xl">
        <AlertCircle size={48} className="mx-auto text-red-600 mb-4" />
        <h2 className="text-xl font-bold font-montserrat text-gray-900 mb-2">
          Схему не знайдено
        </h2>
        <p className="text-sm text-gray-500 font-manrope mb-6">
          {error || 'Запитувана схема не існує або була переміщена.'}
        </p>
        <Link
          to="/schemes"
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-red-600 text-white rounded-xl font-montserrat font-bold text-sm"
        >
          <ArrowLeft size={16} /> Повернутися до каталогу схем
        </Link>
      </div>
      </>
    );
  }

  // Count stock details - по унікальних позиціях, а не по точках на кресленні
  const totalVariantsCount = hotspotGroups.reduce(
    (acc, g) => acc + (g.variants.length > 0 ? g.variants.length : 1),
    0
  );
  const inStockCount = hotspotGroups.reduce((acc, g) => {
    const variants = g.variants.length > 0 ? g.variants : [undefined];
    return acc + variants.filter((v) => isVariantAvailable(g.lead, v)).length;
  }, 0);

  const isCompatibleWithGarageCar = activeCar && (
    activeCar.model.toLowerCase() === schematic.model.toLowerCase()
  );

  // Крихти не мають повторювати одне й те саме: у схемах назва вузла часто
  // збігається з назвою підсистеми чи розділу. Прибираємо пропущене, але
  // поточний вузол лишаємо останнім пунктом (жирним).
  const crumbKey = (value?: string | null) =>
    (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  // Схема, у якій лежить вузол, буває базовою: для Highland власних схем лише
  // чотири, тож бампер показує базову. Тоді назву моделі беремо з контексту
  // (Model 3 Highland), а окремим бейджем чесно кажемо, що схема базова.
  const showBaseSchemeNote =
    isBaseGeneration(schematic.generation) && !isBaseGeneration(contextGen);
  const displayGen = showBaseSchemeNote ? contextGen : schematic.generation;
  // Каталог очікує короткий ключ покоління («Palladium»), а повна мітка
  // («Palladium 2021-2025») їм не розпізнається і вибір покоління скидається
  // на кроці 2 - тому всі сегменти крошок і посилання назад ідуть через ключ.
  const shopQuery = `model=${encodeURIComponent(schematic.model)}&generation=${encodeURIComponent(catalogGenerationKey(contextGen || schematic.generation, schematic.model))}`;
  // Фіксовані шляхи повернення: підсистеми розділу (крок, де обирають вузол) та
  // всі схеми розділу. Обидва не залежать від історії браузера.
  const backToPath = schematic.section
    ? `/schemes?${shopQuery}&section=${encodeURIComponent(schematic.section)}`
    : `/schemes?${shopQuery}`;
  // «Усі схеми розділу» - це прапорець all=1 разом із розділом.
  // Раніше тут передавалась підсистема «all», якої не існує: у магазині така
  // підсистема нічого не знаходила («all» у крихтах і «Схем не знайдено»).
  const allSchemesPath = schematic.section
    ? `/schemes?${shopQuery}&section=${encodeURIComponent(schematic.section)}&all=1`
    : `/schemes?${shopQuery}&all=1`;
  const crumbChain = [
    { label: `${schematic.model} ${displayGen}`, to: `/schemes?${shopQuery}` },
    schematic.section
      ? {
          label: schematic.section,
          to: `/schemes?${shopQuery}&section=${encodeURIComponent(schematic.section)}`,
        }
      : null,
    schematic.subsystem
      ? {
          label: schematic.subsystem,
          to: `/schemes?${shopQuery}&section=${encodeURIComponent(schematic.section)}&subsystem=${encodeURIComponent(schematic.subsystem)}`,
        }
      : null,
    { label: schematic.title, to: null },
  ].filter(Boolean) as { label: string; to: string | null }[];
  const breadcrumbs = crumbChain.filter((item, idx) => {
    const next = crumbChain[idx + 1];
    return !next || crumbKey(item.label) !== crumbKey(next.label);
  });

  return (
    <>
      <SeoHead
        title={`${schematic.title} - схема Tesla ${schematic.model} ${displayGen} | TeslaPartsCenter`}
        description={`Схема \u00ab${schematic.title}\u00bb для Tesla ${schematic.model} ${displayGen}: номери деталей і запчастини з цієї схеми.`}
      />
    <div className="container mx-auto px-3 sm:px-4 py-6 max-w-7xl">
      {/* Toast Notification */}
      {addedToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-gray-900 text-white px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-3 animate-in slide-in-from-bottom-5 duration-200">
          <CheckCircle2 size={18} className="text-green-400" />
          <span className="text-sm font-manrope font-medium">{addedToast}</span>
        </div>
      )}

      {/* Повернення до вибору підсистеми: велика кнопка - на телефоні легко влучити.
          Раніше тут був navigate(-1), тобто крок у ДОВІЛЬНЕ місце історії - через
          це зі схеми можна було вилетіти аж на вибір моделі («повертає на Model 3»).
          Тепер це фіксоване посилання: підсистеми того самого розділу - саме те
          місце, де обирають «ЗАХИСТИ ПЕРЕДНІ / ЗАХИСТИ ЗАДНІ». */}
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <Link
          to={backToPath}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 hover:border-tesla-red hover:text-tesla-red font-montserrat font-bold text-xs sm:text-sm transition-colors cursor-pointer shadow-2xs"
        >
          <ArrowLeft size={16} />
          {schematic.section ? 'До підсистем розділу' : 'До вибору розділу'}
        </Link>
        {schematic.section && (
          <Link
            to={allSchemesPath}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-gray-200 text-gray-500 hover:border-tesla-red hover:text-tesla-red font-manrope font-medium text-xs sm:text-sm transition-colors"
          >
            Усі схеми розділу
          </Link>
        )}
      </div>


      {/* Порядок блоків: спершу швидке перемикання підсистем, потім хлібні крихти -
          так просив замовник (фото від 09.12). */}
      {/* Швидке перемикання підсистем: зі схеми одразу видно сусідні вузли цього
          розділу, тож «ЗАХИСТИ ПЕРЕДНІ» → «ЗАХИСТИ ЗАДНІ» - один клік. */}
      {(!isBaseGeneration(contextGen) && ownGenSubsystems !== null
        ? siblingSubsystems.filter((s) =>
            ownGenSubsystems.includes((s.subsystem || "").trim().toLowerCase())
          )
        : siblingSubsystems
      ).length > 1 && (
        <div className="flex items-center gap-2 mb-4 overflow-x-auto whitespace-nowrap pb-1 -mx-1 px-1 sm:flex-wrap sm:overflow-visible sm:mx-0 sm:px-0 sm:pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <span className="text-[11px] font-montserrat font-bold uppercase tracking-wider text-gray-600 shrink-0">
            Підсистеми розділу
          </span>
          {(!isBaseGeneration(contextGen) && ownGenSubsystems !== null
            ? siblingSubsystems.filter((s) =>
                ownGenSubsystems.includes((s.subsystem || "").trim().toLowerCase())
              )
            : siblingSubsystems
          ).map((sub) => {
            const isCurrent = crumbKey(sub.subsystem) === crumbKey(schematic.subsystem);
            const isBaseSubsystem =
              ownGenSubsystems !== null &&
              !ownGenSubsystems.includes((sub.subsystem || '').trim().toLowerCase());
            const baseBadge = isBaseSubsystem ? (
              <span className="ml-1.5 px-1.5 py-0.5 rounded-md bg-gray-100 border border-gray-200 text-[10px] font-manrope font-semibold text-gray-500">
                базова
              </span>
            ) : null;
            return isCurrent ? (
              <span
                key={sub.subsystem}
                className="inline-flex items-center px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-montserrat font-bold shrink-0"
              >
                {sub.subsystem}
                {baseBadge}
              </span>
            ) : (
              <Link
                key={sub.subsystem}
                to={`/schemes?${shopQuery}&section=${encodeURIComponent(schematic.section)}&subsystem=${encodeURIComponent(sub.subsystem)}`}
                className="inline-flex items-center px-3 py-1.5 rounded-xl bg-white border border-gray-200 text-gray-700 hover:border-tesla-red hover:text-tesla-red text-xs font-montserrat font-bold transition-colors shrink-0"
              >
                {sub.subsystem}
                {baseBadge}
              </Link>
            );
          })}
        </div>
      )}

      {/* Breadcrumbs */}
      <nav className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-gray-500 font-manrope mb-4 min-w-0">
        <Link to="/" className="hover:text-tesla-red transition-colors">
          Каталог
        </Link>
        <ChevronRight size={12} className="text-gray-400 shrink-0" />
        <Link to="/schemes" className="hover:text-tesla-red transition-colors">
          Схеми запчастин Tesla
        </Link>
        {breadcrumbs.map((crumb, idx) => (
          <span
            key={`crumb-${idx}-${crumb.label}`}
            className="flex items-center gap-1.5 sm:gap-2 min-w-0 max-w-full"
          >
            <ChevronRight size={12} className="text-gray-400 shrink-0" />
            {crumb.to ? (
              <Link to={crumb.to} className="hover:text-tesla-red transition-colors break-words">
                {crumb.label}
              </Link>
            ) : (
              <span className="text-gray-900 font-semibold break-words">{crumb.label}</span>
            )}
          </span>
        ))}
      </nav>

      {/* Header Info */}
      <div className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black font-montserrat text-tesla-dark tracking-tight flex flex-wrap items-center gap-2">
            <span>{schematic.title}</span>
            <span className="text-gray-400 font-light">•</span>
            <span className="text-gray-700 font-semibold text-xl sm:text-2xl">
              {schematic.model} {displayGen}
            </span>
          </h1>
          {showBaseSchemeNote && (
            <div className="mt-2 flex flex-col gap-1.5 max-w-2xl">
              <span className="inline-flex w-fit items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-100 border border-gray-200 text-[11px] font-montserrat font-bold text-gray-600">
                <Info size={12} className="text-gray-400 shrink-0" />
                Базова схема {schematic.model}
              </span>
              <p className="text-xs sm:text-sm text-gray-500 font-manrope">
                Окремої схеми для {displayGen} немає - показано базову. Додати власну можна в адмінці: Схеми -&gt; покоління {displayGen}.
              </p>
            </div>
          )}
          <p className="text-xs sm:text-sm text-gray-500 font-manrope mt-1">
            Номер на схемі та у списку - посилання на деталь.
          </p>
        </div>

        {/* Compatibility badge */}
        {activeCar && isCompatibleWithGarageCar && (
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 bg-green-50 border border-green-200/80 rounded-full text-xs font-montserrat font-bold text-green-700 shadow-2xs">
            <ShieldCheck size={16} className="text-green-600 shrink-0" />
            <span>Сумісно з вашим авто: Tesla {activeCar.model} ({activeCar.year})</span>
          </div>
        )}
      </div>

      {/* Two-column layout: Left = Diagram, Right = Parts list */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* LEFT: Schematic diagram with hotspots */}
        <div
          className={`lg:col-span-6 xl:col-span-7 rounded-2xl sm:rounded-3xl shadow-sm flex flex-col ${
            expanded
              ? 'fixed inset-0 z-[110] m-0 p-1.5 sm:p-3 border-0 bg-black/95'
              : 'bg-white p-3 sm:p-5 border border-gray-100 lg:sticky lg:top-24'
          }`}
        >
          <div className="flex items-center justify-between mb-2 lg:hidden">
            <span
              className={`font-montserrat font-bold text-xs ${
                expanded ? 'text-white' : 'text-gray-800'
              }`}
            >
              Схема вузла ({pluralParts(hotspotGroups.length)})
            </span>
            <span
              className={`text-[11px] font-manrope ${
                expanded ? 'text-gray-300' : 'text-gray-400'
              }`}
            >
              {expanded ? 'Esc - вийти' : 'Клікніть номер для вибору'}
            </span>
          </div>

          <div
            ref={frameRef}
            className={`relative w-full rounded-xl sm:rounded-2xl overflow-hidden bg-[#fafafa] select-none ${
              expanded
                ? 'flex-1 min-h-0 border-0'
                : 'border border-gray-100 min-h-[220px] sm:min-h-[400px]'
            } ${zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''}`}
            onPointerDown={onPanStart}
            onPointerMove={onPanMove}
            onPointerUp={onPanEnd}
            onPointerLeave={onPanEnd}
            onDoubleClick={(e) => {
              // Подвійний клік по кнопках (тулбар, повний екран, точки) не має
              // скидати масштаб - реагуємо лише на подвійний клік по кресленню
              if ((e.target as HTMLElement).closest('button')) return;
              if (zoom > 1) resetZoom();
              else applyZoom(3);
            }}
            style={{ touchAction: zoom > 1 ? 'none' : 'auto' }}
          >
            {/* Тулбар масштабу - як в оригінальному каталозі Tesla.
                stopPropagation важливий: інакше два швидкі кліки по «+» летять
                у полотно як dblclick і скидають масштаб на 100 %. */}
            {toolbarHidden ? (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setToolbarHidden(false); }}
                title="Показати панель масштабу"
                onDoubleClick={(e) => e.stopPropagation()}
                className="absolute left-2 top-2 z-30 w-8 h-8 flex items-center justify-center rounded-xl bg-white/95 backdrop-blur border border-gray-200 shadow-md text-gray-500 hover:text-tesla-red transition-colors cursor-pointer"
              >
                <ZoomIn size={15} />
              </button>
            ) : (
            <div
              className="absolute left-2 top-2 z-30 flex flex-col items-center gap-0.5 rounded-2xl bg-white/95 backdrop-blur border border-gray-200 shadow-md p-1"
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); zoomIn(); }}
                disabled={zoom >= MAX_ZOOM}
                title="Збільшити"
                className={`w-8 h-8 flex items-center justify-center rounded-xl transition-colors ${
                  zoom >= MAX_ZOOM ? 'text-gray-300' : 'text-gray-700 hover:bg-red-50 hover:text-tesla-red cursor-pointer'
                }`}
              >
                <Plus size={18} />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); resetZoom(); }}
                title="Скинути масштаб"
                className="w-8 h-8 flex items-center justify-center rounded-xl text-gray-500 hover:bg-red-50 hover:text-tesla-red transition-colors cursor-pointer"
              >
                <RotateCcw size={15} />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); zoomOut(); }}
                disabled={zoom <= MIN_ZOOM}
                title="Зменшити"
                className={`w-8 h-8 flex items-center justify-center rounded-xl transition-colors ${
                  zoom <= MIN_ZOOM ? 'text-gray-300' : 'text-gray-700 hover:bg-red-50 hover:text-tesla-red cursor-pointer'
                }`}
              >
                <Minus size={18} />
              </button>
              <span
                className={`text-[10px] font-montserrat font-bold pb-0.5 ${
                  overCrisp ? 'text-amber-600' : 'text-gray-500'
                }`}
                title={
                  overCrisp
                    ? `Файл схеми ${naturalWidth}px - до ${Math.round(crispLimit * 100)}% збільшення різке, далі зображення розтягується понад оригінал. Щоб наближати без втрат, завантажте більшу картинку в адмінці.`
                    : `Різке збільшення до ${Math.round(crispLimit * 100)}%`
                }
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setToolbarHidden(true); }}
                title="Сховати панель масштабу"
                className="w-8 h-6 flex items-center justify-center rounded-xl text-gray-400 hover:bg-red-50 hover:text-tesla-red transition-colors cursor-pointer"
              >
                <ChevronUp size={14} />
              </button>
            </div>
            )}

            {/* На весь екран. Раніше тут був Fullscreen API, який на мобільних
                Safari/iOS не підтримується - кнопка мовчки не працювала. Тепер це
                наш оверлей: той самий DOM фіксується на весь в'юпорт (зум, пан і
                точки працюють далі), працює скрізь - і на телефоні, і на десктопі. */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((v) => !v);
              }}
              title={expanded ? 'Закрити повний екран' : 'На весь екран'}
              aria-label={expanded ? 'Закрити повний екран' : 'На весь екран'}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute right-2 top-2 z-30 w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center rounded-xl bg-white/95 backdrop-blur border border-gray-200 shadow-md text-gray-600 hover:text-tesla-red transition-colors cursor-pointer"
            >
              {expanded ? <X size={16} /> : <Maximize2 size={15} />}
            </button>

            {/* Все, що масштабується разом: креслення + точки деталей.
                Обгортка задає висоту під повернуте полотно: при 90/270 пропорції
                міняються місцями, інакше повернута схема обрізалася б рамкою. */}
            <div
              className={`relative w-full ${isQuarterTurn && hasEffectiveImageDims ? 'shrink-0' : ''}`}
              style={{
                aspectRatio:
                  isQuarterTurn && hasEffectiveImageDims
                    ? `${effectiveImageHeight} / ${effectiveImageWidth}`
                    : undefined,
              }}
            >
            <div
              className={
                isQuarterTurn && hasEffectiveImageDims
                  ? 'absolute left-1/2 top-1/2'
                  : 'relative w-full'
              }
              style={{
                // Полотно точок = рівно пропорції картинки. Точки позиціонуються
                // у відсотках від цього боксу, тому будь-який зайвий відступ
                // контейнера (min-height, padding) зсував би їх - тепер бокс
                // завжди має форму файлу, ще до його завантаження.
                // При 90/270 бокс ширший за рамку і центрований у ній, rotate у
                // transform розгортає його рівно на ширину рамки без обрізки.
                aspectRatio:
                  isQuarterTurn && hasEffectiveImageDims
                    ? `${effectiveImageWidth} / ${effectiveImageHeight}`
                    : schematic.image_width && schematic.image_height
                      ? `${schematic.image_width} / ${schematic.image_height}`
                      : undefined,
                width:
                  isQuarterTurn && hasEffectiveImageDims
                    ? `${(effectiveImageWidth / effectiveImageHeight) * 100}%`
                    : undefined,
                height:
                  isQuarterTurn && hasEffectiveImageDims
                    ? `${(effectiveImageHeight / effectiveImageWidth) * 100}%`
                    : undefined,
                transform:
                  isQuarterTurn && hasEffectiveImageDims
                    ? `translate(${pan.x}px, ${pan.y}px) translate(-50%, -50%) scale(${zoom}) rotate(${rotationDeg}deg)`
                    : rotationDeg !== 0
                      ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotationDeg}deg)`
                      : `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                transition: dragRef.current.active ? 'none' : 'transform 120ms ease-out',
              }}
              onClickCapture={suppressClickAfterPan}
            >
            {schematic.image_url ? (
              <img
                src={mediaUrl(getFullImageUrl(schematic.image_url))}
                alt={schematic.title}
                draggable={false}
                // Реальні пропорції з API: контейнер = картинка, точки не з'їжджають
                // (і місце під фото зарезервоване ще до завантаження - без CLS).
                width={schematic.image_width || undefined}
                height={schematic.image_height || undefined}
                fetchPriority="high"
                loading="eager"
                onLoad={(e) => {
                  setNaturalWidth(e.currentTarget.naturalWidth);
                  setNaturalHeight(e.currentTarget.naturalHeight);
                  setBaseWidth(e.currentTarget.clientWidth);
                }}
                className="block w-full h-full object-contain pointer-events-none"
              />
            ) : (
              <div className="text-gray-500 text-sm font-manrope p-8">Зображення схеми відсутнє</div>
            )}

            {/* Red Hotspot Pins */}
            {schematic.hotspots.map((h) => {
              const groupKey = groupKeyByHotspotId[h.id];
              const isActive = isGroupSelected(groupKey);
              const isHovered = hoveredGroupKey === groupKey;
              const displayCode = hotspotDisplayCode(h);
              return (
                <button
                  key={h.id}
                  style={{
                    left: `${h.x}%`,
                    top: `${h.y}%`,
                    transform: 'translate(-50%, -50%)'
                  }}
                  onClick={(e) => {
                    let clickedHotspot = h;
                    if (rotationDeg === 0) {
                      const container = e.currentTarget.parentElement;
                      const nearest = container
                        ? nearestHotspotAt(e.clientX, e.clientY, container)
                        : null;
                      if (nearest) clickedHotspot = nearest;
                    }
                    const target = pinTargetFor(clickedHotspot);
                    if (target) navigate(target);
                    else handleSelectHotspot(clickedHotspot);
                  }}
                  onMouseEnter={() => setHoveredGroupKey(groupKey)}
                  onMouseLeave={() => setHoveredGroupKey((prev) => (prev === groupKey ? null : prev))}
                  onFocus={() => setHoveredGroupKey(groupKey)}
                  onBlur={() => setHoveredGroupKey((prev) => (prev === groupKey ? null : prev))}
                  title={displayCode ? `#${h.number} - ${displayCode}: ${h.name}` : `#${h.number}: ${h.name}`}
                  className={`group absolute w-11 h-11 flex items-center justify-center cursor-pointer touch-manipulation ${
                    isActive ? 'z-40' : isHovered ? 'z-30' : 'z-10'
                  }`}
                >
                  <span
                    className={`w-5 h-5 sm:w-7 sm:h-7 rounded-full flex items-center justify-center font-montserrat font-black text-[9px] sm:text-xs transition-all duration-200 pointer-events-none ${
                      isActive
                        ? 'bg-white text-tesla-red ring-4 sm:ring-[5px] ring-tesla-red scale-[1.45] shadow-lg shadow-red-500/50 animate-pulse'
                        : isHovered
                          ? 'bg-red-600 text-white ring-4 ring-red-200 scale-125 shadow-lg shadow-red-500/40'
                          : 'bg-red-600 text-white group-hover:scale-110 shadow-sm group-hover:shadow'
                    }`}
                  >
                    {rotationDeg !== 0 ? (
                      <span
                        className="inline-block leading-none"
                        style={{ transform: `rotate(${-rotationDeg}deg)` }}
                      >
                        {h.number}
                      </span>
                    ) : (
                      h.number
                    )}
                  </span>
                </button>
              );
            })}
            </div>
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between text-[11px] text-gray-500 font-manrope px-1">
            <span className="hidden sm:inline">
              {hotspotGroups.length > 0 ? (
                <>
                  Наведіть на номер - підсвітиться деталь у списку (і навпаки). Клік закріплює вибір
                  • масштаб: +/− , коліщатко з Ctrl або подвійний клік, тягніть мишкою щоб рухати
                </>
              ) : (
                <>
                  Для цієї схеми інтерактивні точки ще не розставлені. Креслення можна збільшувати
                  (+/− , коліщатко з Ctrl або подвійний клік) і гортати мишкою, а товари підсистеми -
                  у списку праворуч.
                </>
              )}
            </span>
            <span className="sm:hidden">
              {hotspotGroups.length > 0
                ? 'Натисніть на червоний номер - деталь підсвітиться у списку'
                : 'Інтерактивні точки ще не розставлені - доступні збільшення креслення і товари підсистеми'}
            </span>
            <span
              className={`font-semibold hidden sm:inline ${
                expanded ? 'text-gray-300' : 'text-gray-600'
              }`}
            >
              {pluralParts(hotspotGroups.length)} на схемі
            </span>
          </div>
        </div>

        {/* RIGHT: Parts List (Деталі вузла) */}
        <div className="lg:col-span-6 xl:col-span-5 space-y-4">
          {/* Header of parts list */}
          <div className="flex items-center justify-between gap-2 px-1 flex-wrap">
            <h2 className="text-lg font-black font-montserrat text-gray-900">
              Деталі вузла
            </h2>
            <div className="flex items-center gap-3">
              {Object.values(expandedVariants).some(Boolean) && (
                <button
                  type="button"
                  onClick={collapseAllVariants}
                  className="inline-flex items-center gap-1.5 text-xs font-montserrat font-bold text-gray-500 hover:text-tesla-red transition-colors cursor-pointer"
                  title="Згорнути всі розкриті списки деталей"
                >
                  <ChevronUp size={14} />
                  Згорнути все
                </button>
              )}
              <span className="text-xs font-manrope text-gray-500">
                <strong className="text-gray-800">{inStockCount}</strong> в наявності •{' '}
                <strong className="text-gray-800">{totalVariantsCount - inStockCount}</strong> немає в наявності
              </span>
            </div>
          </div>

          {/* Cards List */}
          <div className="space-y-3">
            {hotspotGroups.map((group) => {
              const h = group.lead;
              const isActive = isGroupSelected(group.key);
              const isHovered = hoveredGroupKey === group.key;
              const isExpanded = expandedVariants[h.id] ?? false;
              const variants = group.variants;
              const hasMultipleVariants = variants.length > 1;
              // Код точки: власний або з першого варіанта; порожній - рядка коду немає
              const displayCode =
                hotspotDisplayCode(h) ||
                group.hotspots.map((item) => hotspotDisplayCode(item)).find(Boolean) ||
                '';

              // Ціну показуємо лише для позицій, які реально є в каталозі
              const availableVariants = variants.filter((v) => isVariantAvailable(h, v));
              const hotspotAvailable = isVariantAvailable(h, variants[0]);
              const hasAvailable = availableVariants.length > 0;
              const minPrice = hasAvailable
                ? Math.min(...availableVariants.map((v) => v.priceUAH))
                : null;

              return (
                <div
                  key={group.key}
                  ref={(el) => (partRefs.current[h.id] = el)}
                  onClick={() => handleSelectHotspot(h)}
                  onMouseEnter={() => setHoveredGroupKey(group.key)}
                  onMouseLeave={() => setHoveredGroupKey((prev) => (prev === group.key ? null : prev))}
                  className={`bg-white rounded-2xl border transition-all duration-200 overflow-hidden shadow-2xs ${
                    isActive
                      ? 'border-tesla-red ring-2 ring-tesla-red/15 shadow-md'
                      : isHovered
                        ? 'border-tesla-red/60 bg-red-50/40 ring-1 ring-red-100 shadow-sm'
                        : 'border-gray-200/90 hover:border-gray-300'
                  }`}
                >
                  {/* Top row of part item */}
                  <div className="p-4 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      {/* Number badge */}
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectHotspot(h);
                        }}
                        className={`w-7 h-7 rounded-full flex items-center justify-center font-montserrat font-bold text-xs shrink-0 cursor-pointer transition-all ${
                          isActive || isHovered
                            ? 'bg-red-600 text-white ring-2 ring-red-200'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                        }`}
                      >
                        {h.number}
                      </div>

                      <div>
                        {/* Part Number */}
                        {displayCode && (
                          <div className="font-mono text-xs font-bold text-gray-600 tracking-wider">
                            {displayCode}
                          </div>
                        )}

                        {/* Name */}
                        <h3 className="font-montserrat font-bold text-sm text-gray-900 mt-0.5 leading-snug">
                          {productPathFor(h) ? (
                            <Link
                              to={productPathFor(h) as string}
                              onClick={(e) => e.stopPropagation()}
                              title="Відкрити картку товару"
                              className="hover:text-tesla-red underline decoration-gray-300 decoration-dotted underline-offset-2 transition-colors"
                            >
                              {h.name}
                            </Link>
                          ) : (
                            h.name
                          )}
                        </h3>

                        {/* Variants summary badge */}
                        <div className="mt-1.5 flex items-center gap-2">
                          <span
                            className={`inline-block w-2 h-2 rounded-full ${
                              hasAvailable ? 'bg-emerald-500' : 'bg-gray-300'
                            }`}
                          ></span>
                          <span className="text-xs text-gray-500 font-manrope">
                            {variants.length > 0
                              ? `${variants.length} ${pluralVariants(variants.length)}`
                              : '1 варіант'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Price & Action Button */}
                    <div className="text-right shrink-0 flex flex-col items-end">
                      {hasAvailable && minPrice !== null ? (
                        <div className="text-xs text-gray-500 font-manrope">
                          {hasMultipleVariants ? 'від ' : ''}
                          <strong className="text-base font-black font-montserrat text-gray-900">
                            {convertPrice(minPrice)}
                          </strong>
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-100 text-gray-500 text-[11px] font-manrope font-semibold whitespace-nowrap">
                          Немає в наявності
                        </span>
                      )}

                      {hasMultipleVariants ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleVariants(h.id);
                          }}
                          className={`mt-2 inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-montserrat font-bold transition-all cursor-pointer ${
                            isExpanded
                              ? 'bg-red-600 text-white shadow-xs'
                              : 'bg-gray-100 hover:bg-gray-200 text-gray-800'
                          }`}
                        >
                          <span>{isExpanded ? 'Згорнути' : 'Обрати'}</span>
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                      ) : hotspotAvailable ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddToCart(h, variants[0]);
                          }}
                          className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gray-900 hover:bg-tesla-red text-white rounded-xl text-xs font-montserrat font-bold transition-all cursor-pointer shadow-xs active:scale-95"
                        >
                          <ShoppingCart size={13} />
                          В кошик
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Collapsible Variants List */}
                  {isExpanded && variants.length > 0 && (
                    <div className="bg-gray-50/70 border-t border-gray-100 p-3 space-y-2 animate-in fade-in duration-150">
                      {variants.map((v, vIdx) => (
                        <div
                          key={vIdx}
                          className="bg-white p-3 rounded-xl border border-gray-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
                        >
                          {/* Badges & Name */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-montserrat font-bold ${
                                v.type === 'analog'
                                  ? 'bg-amber-50 text-amber-700 border border-amber-200/80'
                                  : 'bg-blue-50 text-blue-700 border border-blue-200/80'
                              }`}
                            >
                              {v.type === 'analog' ? 'Аналог' : 'Оригінал'}
                            </span>

                            <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 text-[11px] font-manrope font-medium">
                              {v.condition === 'used' ? 'Б/В' : 'Новий'}
                            </span>

                            {isVariantAvailable(h, v) ? (
                              <span className="text-[11px] font-manrope text-emerald-600 font-semibold flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                В наявності
                              </span>
                            ) : (
                              <span className="text-[11px] font-manrope text-gray-500 font-semibold flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-gray-300"></span>
                                Немає в наявності
                              </span>
                            )}

                            {v.name && (
                              productPathFor(h, v) ? (
                                <Link
                                  to={productPathFor(h, v) as string}
                                  onClick={(e) => e.stopPropagation()}
                                  title="Відкрити картку товару"
                                  className="inline-flex items-center gap-1 text-xs text-gray-600 hover:text-tesla-red font-manrope ml-1 underline decoration-dotted underline-offset-2 transition-colors"
                                >
                                  {variantDisplayName(h, v)}
                                  <ExternalLink size={12} className="shrink-0 opacity-70" />
                                </Link>
                              ) : (
                                <span className="text-xs text-gray-600 font-manrope ml-1">
                                  {variantDisplayName(h, v)}
                                </span>
                              )
                            )}
                          </div>

                          {/* Price & Add to Cart button */}
                          <div className="flex items-center justify-between sm:justify-end gap-3 self-end sm:self-center">
                            {isVariantAvailable(h, v) ? (
                              <>
                                <span className="font-montserrat font-black text-sm text-gray-900">
                                  {convertPrice(v.priceUAH)}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleAddToCart(h, v);
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-montserrat font-bold transition-all shadow-xs active:scale-95 cursor-pointer"
                                >
                                  <ShoppingCart size={13} />
                                  В кошик
                                </button>
                              </>
                            ) : (
                              <span className="text-[11px] font-manrope text-gray-500 font-semibold">
                                Немає в наявності
                              </span>
                            )}
                          </div>
                        </div>
                      ))}

                      {/* Явна кнопка «Згорнути» - щоб з телефона було очевидно, як закрити список */}
                      <div className="pt-1 flex justify-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleVariants(h.id);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-gray-200 text-[11px] font-montserrat font-bold text-gray-500 hover:text-tesla-red hover:border-tesla-red/40 transition-colors cursor-pointer"
                        >
                          <ChevronUp size={13} />
                          Згорнути
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {/* Схема без розставлених точок: чесно пояснюємо і показуємо товари
                підсистеми, щоб сторінка не була порожньою картинкою з підказкою
                про номери, яких немає. Коли точки розставлять в адмінці, цей
                блок зникне сам - спрацює звичайний список деталей за номерами. */}
            {hotspotGroups.length === 0 && (
              <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-2xs">
                <div className="flex items-start gap-3">
                  <Info size={20} className="text-gray-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="font-montserrat font-bold text-gray-900 text-sm">
                      Точки на цій схемі ще не розставлені
                    </p>
                    <p className="text-sm text-gray-500 font-manrope mt-1">
                      {subsystemProducts.length > 0
                        ? 'Номерів деталей на кресленні поки немає, тому нижче - усі товари цієї підсистеми списком.'
                        : 'Номерів деталей на кресленні поки немає, а в підсистемі ще не повʼязано товарів. Креслення можна збільшувати, щоб розглянути вузол.'}
                    </p>
                  </div>
                </div>
                {subsystemProducts.length > 0 && (
                  <div className="mt-4 space-y-2">
                    {subsystemProducts.map((product) => (
                      <div
                        key={product.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <Link
                            to={`/product/${product.id}`}
                            className="text-sm font-manrope font-semibold text-gray-900 hover:text-tesla-red line-clamp-2"
                          >
                            {product.name}
                          </Link>
                          {product.detail_number && (
                            <p className="text-xs font-manrope text-gray-500 mt-0.5">
                              {product.detail_number}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-sm font-montserrat font-bold text-gray-900 whitespace-nowrap">
                            {convertPrice(product.priceUAH)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onAddToCart(product)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-900 text-white text-xs font-montserrat font-bold hover:bg-tesla-red transition-colors cursor-pointer min-h-[44px]"
                            aria-label={`Додати в кошик: ${product.name}`}
                          >
                            <ShoppingCart size={14} />
                            <span className="hidden sm:inline">В кошик</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
};
