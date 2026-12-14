import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Layers, ArrowRight, MapPin } from 'lucide-react';
import { api } from '../services/api';
import { SubcategorySchemeSummary } from '../types';
import { mediaUrl } from '../utils/media';
import { useActiveCar } from '../utils/garageMatch';
import {
  catalogGenerationKey,
  compareSchematicListItems,
  isBaseGeneration,
  normalizeGenerationKey,
  normalizeModelName,
} from '../utils/schematicGeneration';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000';

/** «1 точка / 2 точки / 5 точок» */
const pluralPoints = (n: number) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} точка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} точки`;
  return `${n} точок`;
};

/**
 * Блок «Схема цього вузла» на сторінці підкатегорії каталогу.
 *
 * Якщо для підкатегорії («ЗАХИСТИ ПЕРЕДНІ») є схема - показуємо її поруч із
 * товарами, щоб клієнт міг піти і в деталі, і на схему вузла.
 */
interface SchemeSeed {
  subcategoryId?: number;
  schemes?: SubcategorySchemeSummary[];
}

/**
 * Схеми, вбудовані бекендом у prerender-HTML (`window.__CATEGORY_PAGE__`).
 * Якщо вони належать саме цій підкатегорії - показуємо їх одразу: блок не
 * з'являється після запиту і не зсуває товари нижче (CLS на /category/.../sub/...).
 */
const readSeedSchemes = (
  subcategoryId: number | null | undefined
): SubcategorySchemeSummary[] | null => {
  if (!subcategoryId) return null;
  try {
    const raw = window.__CATEGORY_PAGE__ as SchemeSeed | undefined;
    if (!raw || raw.subcategoryId !== subcategoryId) return null;
    return Array.isArray(raw.schemes) ? raw.schemes : null;
  } catch {
    return null;
  }
};

export const SubcategoryScheme: React.FC<{
  subcategoryId?: number | null;
  contextGeneration?: string;
  /** Модель каталогу (назва категорії, напр. «Model 3») - блок показує лише її схеми */
  contextModel?: string;
}> = ({ subcategoryId, contextGeneration, contextModel }) => {
  const seedSchemes = readSeedSchemes(subcategoryId);
  const [schemes, setSchemes] = useState<SubcategorySchemeSummary[]>(
    seedSchemes ?? []
  );
  const [loaded, setLoaded] = useState(seedSchemes !== null);
  // Покоління, у контексті якого покупець дивиться вузол: з URL (?generation=)
  // або з активного авто в гаражі. Якщо воно конкретне (Highland), а схема
  // лежить у базовому поколінні - кажемо про це бейджем «базова».
  const [searchParams] = useSearchParams();
  const activeCar = useActiveCar();
  const paramGen = (searchParams.get('generation') || '').trim();
  const [branchGen, setBranchGen] = useState('');
  useEffect(() => {
    if (paramGen || (contextGeneration || '').trim() || !subcategoryId) return;
    let cancelled = false;
    api
      .getSubcategoryGeneration(subcategoryId)
      .then((r) => {
        if (!cancelled) setBranchGen((r.generation || '').trim());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [paramGen, contextGeneration, subcategoryId]);
  const contextGen =
    paramGen ||
    (contextGeneration || '').trim() ||
    branchGen ||
    (activeCar?.generation || '').trim();
  const contextIsSpecific = Boolean(contextGen) && !isBaseGeneration(contextGen);
  const isBaseScheme = (generation?: string | null) =>
    contextIsSpecific && isBaseGeneration(generation);
  const schemeUrl = (schemeId: number) =>
    contextGen
      ? `/schemes/${schemeId}?generation=${encodeURIComponent(contextGen)}`
      : `/schemes/${schemeId}`;

  useEffect(() => {
    let cancelled = false;
    if (seedSchemes) {
      // поіт уже в HTML - запит не робимо, вміст більше не змінюється
      setLoaded(true);
      return;
    }
    if (!subcategoryId) {
      setSchemes([]);
      setLoaded(true);
      return;
    }
    api
      .getSchematicsForSubcategory(subcategoryId)
      .then((list) => {
        if (!cancelled) setSchemes(list);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [subcategoryId, seedSchemes]);

  if (!loaded || schemes.length === 0) return null;

  // Бекенд for-subcategory підбирає схеми лише за назвою вузла/підсистеми і
  // без фільтра по моделі, тож відсікаємо чужі моделі й покоління тут:
  // блок цього вузла показує лише схеми своєї моделі та покоління.
  // Покоління порівнюємо за нормалізованим ключем - «Classic 2017-2023» у
  // схемі й «Classic» у контексті каталогу це одне покоління.
  const contextModelKey = normalizeModelName(contextModel);
  const contextGenKey = normalizeGenerationKey(contextGen);
  const seenSchemeIds = new Set<number>();
  const visibleSchemes = schemes.filter((s) => {
    if (seenSchemeIds.has(s.id)) return false;
    seenSchemeIds.add(s.id);
    const schemeModelKey = normalizeModelName(s.model);
    if (contextModelKey && schemeModelKey && schemeModelKey !== contextModelKey)
      return false;
    const schemeGenKey = normalizeGenerationKey(s.generation);
    if (contextGenKey && schemeGenKey && schemeGenKey !== contextGenKey)
      return false;
    return true;
    // sort_order (якщо бекенд віддав) - головний, рік з назви - tie-break:
    // редакції різних років одного вузла йдуть за зростанням року.
  }).sort(compareSchematicListItems);
  // Контекст відомий, своїх схем немає, а чужі відповідь принесла - не
  // показуємо блок взагалі, щоб не підмішувати креслення іншої моделі.
  if (visibleSchemes.length === 0) return null;

  const imageUrl = (url: string) =>
    !url ? '' : url.startsWith('http') ? url : `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;

  // 480w-WebP для будь-якого формату: частина схем - PNG на 100+ КБ, а картка
  // показує їх ~140 px. Варіант генерується на першому запиті (VariantStaticFiles).
  const thumb480 = (url: string) => {
    const full = mediaUrl(imageUrl(url));
    return /\.(webp|png|jpe?g)$/i.test(full) ? full.replace(/\.(webp|png|jpe?g)$/i, '-480.webp') : null;
  };

  // Одна схема - показуємо звичайну широку картку.
  // Кілька схем (напр. на сторінці розділу «ЗОВНІШНЄ ОЗДОБЛЕННЯ») - компактний
  // рядок, що гортається: раніше сім карток займали пів екрана.
  if (visibleSchemes.length > 1) {
    const first = visibleSchemes[0];
    const allLink = `/schemes?model=${encodeURIComponent(first.model)}&generation=${encodeURIComponent(
      catalogGenerationKey(first.generation || '', first.model)
    )}&section=${encodeURIComponent(first.section || '')}&all=1`;

    return (
      <div className="mb-6">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-montserrat font-bold text-tesla-red">
            <Layers size={12} />
            Схеми цього вузла ({visibleSchemes.length})
          </span>
          <Link
            to={allLink}
            className="inline-flex items-center gap-1 text-xs font-montserrat font-bold text-tesla-red hover:underline"
          >
            Усі схеми розділу
            <ArrowRight size={13} />
          </Link>
        </div>

        <div className="flex gap-2.5 overflow-x-auto pb-1 -mx-1 px-1">
          {visibleSchemes.map((scheme) => (
            <Link
              key={scheme.id}
              to={schemeUrl(scheme.id)}
              className="group flex items-center gap-2.5 p-2.5 rounded-xl border border-tesla-red/25 bg-white hover:border-tesla-red hover:shadow-md transition-all shrink-0 w-[230px]"
            >
              <div className="w-12 h-12 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center overflow-hidden shrink-0">
                {scheme.image_url ? (
                  <img
                    src={thumb480(scheme.image_url) || mediaUrl(imageUrl(scheme.image_url))}
                    alt={scheme.title}
                    width={100}
                    height={100}
                    onError={(e) => {
                      const img = e.currentTarget;
                      img.src = mediaUrl(imageUrl(scheme.image_url));
                    }}
                    className="max-h-full max-w-full object-contain transition-transform duration-300"
                  />
                ) : (
                  <Layers size={20} className="text-gray-300" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="font-montserrat font-bold text-xs text-gray-900 truncate"
                    title={scheme.title}
                  >
                    {scheme.title}
                  </span>
                  {isBaseScheme(scheme.generation) && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-gray-100 border border-gray-200 text-xs font-manrope font-semibold text-gray-500">
                      базова
                    </span>
                  )}
                </div>
                <div
                  className="text-xs text-gray-400 font-manrope mt-0.5 truncate"
                  title={[scheme.model, scheme.generation, pluralPoints(scheme.hotspots_count)]
                    .filter(Boolean)
                    .join(' • ')}
                >
                  {[scheme.model, scheme.generation].filter(Boolean).join(' • ')}
                  {(scheme.model || scheme.generation) ? ' • ' : ''}
                  {pluralPoints(scheme.hotspots_count)}
                  {scheme.subsystem && scheme.subsystem !== scheme.title
                    ? ` • ${scheme.subsystem}`
                    : ''}
                </div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mb-6 space-y-3">
      {visibleSchemes.map((scheme) => (
        <Link
          key={scheme.id}
          to={schemeUrl(scheme.id)}
          className="group flex flex-col sm:flex-row items-center gap-4 p-4 rounded-2xl border-2 border-tesla-red/25 bg-white hover:border-tesla-red hover:shadow-lg transition-all duration-200"
        >
          <div className="w-full sm:w-28 h-24 sm:h-20 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-center overflow-hidden shrink-0">
            {scheme.image_url ? (
              <img
                src={thumb480(scheme.image_url) || mediaUrl(imageUrl(scheme.image_url))}
                srcSet={
                  thumb480(scheme.image_url)
                    ? `${thumb480(scheme.image_url)} 480w, ${mediaUrl(imageUrl(scheme.image_url))} 1600w`
                    : undefined
                }
                sizes="112px"
                alt={scheme.title}
                width={140}
                height={140}
                loading="lazy"
                onError={(e) => {
                  // Мініатюри може не бути (стара схема) - показуємо оригінал,
                  // щоб картка ніколи не лишалась з битою картинкою.
                  const img = e.currentTarget;
                  img.removeAttribute('srcset');
                  img.src = imageUrl(scheme.image_url);
                }}
                className="max-h-full max-w-full object-contain transition-transform duration-300"
              />
            ) : (
              <Layers size={28} className="text-gray-300" />
            )}
          </div>

          <div className="min-w-0 flex-1 text-center sm:text-left">
            {/* red-700 замість tesla-red: чистий #e82127 на білому дає 4.49:1
                і не проходить WCAG AA для дрібного тексту (Lighthouse color-contrast) */}
            <div className="inline-flex items-center gap-1.5 text-xs font-montserrat font-bold text-red-700 mb-1">
              <Layers size={12} />
              Схема цього вузла
            </div>
            <div className="font-montserrat font-bold text-gray-900 leading-snug">
              <span className="inline-flex items-center gap-1.5">
                {scheme.title}
                {isBaseScheme(scheme.generation) && (
                  <span className="px-1.5 py-0.5 rounded-md bg-gray-100 border border-gray-200 text-xs font-manrope font-semibold text-gray-500">
                    базова
                  </span>
                )}
              </span>
            </div>
            <div className="text-xs text-gray-500 font-manrope mt-0.5">
              {scheme.model}{' '}
              {isBaseScheme(scheme.generation) ? contextGen : scheme.generation} • {scheme.section}
              {scheme.subsystem ? ` • ${scheme.subsystem}` : ''}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="inline-flex items-center gap-1 text-xs font-bold text-red-700 bg-red-50 border border-red-100 px-2.5 py-1 rounded-full font-montserrat">
              <MapPin size={11} />
              {pluralPoints(scheme.hotspots_count)}
            </span>
            {/* red-600 (#dc2626): білий текст на #e82127 - 4.49:1, теж не проходить AA */}
            <span className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 group-hover:bg-red-700 text-white rounded-xl text-xs font-montserrat font-bold transition-colors whitespace-nowrap">
              Переглянути на схемі
              <ArrowRight size={13} />
            </span>
          </div>
        </Link>
      ))}
    </div>
  );
};

export default SubcategoryScheme;
