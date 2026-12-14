/**
 * Покоління в схемах EPC. У БД більшість схем лежить у базовому поколінні
 * («Стандартна», у каталозі воно підписане як «Classic»): власні схеми є лише
 * для окремих поколінь (Model 3 Highland, Model Y Juniper). Хелпер відрізняє
 * базове покоління від конкретного, щоб сторінка не вдавала, що базова схема -
 * це схема обраного покупцем покоління.
 */
const BASE_GENERATIONS = [
  '',
  'стандартна',
  'стандарт',
  'standard',
  'base',
  'базова',
  'classic',
  'класик',
];

/**
 * Код періоду покоління - єдине правило, синхронне з бекендом
 * (`_is_generation_code` у routers/schematics.py): рядок починається з року
 * 19xx/20xx, далі дефіс або багатокрапка. Відкритий кінець дозволений
 * («2025-», «2025 - ...», «2025...»). Одиночний рік без дефісу («2025») -
 * НЕ покоління, як і «1111» / «39» (рік має бути 19xx/20xx).
 */
export const isGenerationCode = (code?: string | null): boolean =>
  /^\s*(?:19|20)\d{2}\s*(?:-|\.\.\.)/.test(code || '');

/** Рік початку покоління з коду періоду або null, якщо це не код покоління */
export const generationStartYear = (code?: string | null): number | null => {
  const match = (code || '').match(/^\s*((?:19|20)\d{2})\s*(?:-|\.\.\.)/);
  return match ? Number(match[1]) : null;
};

/**
 * Хвостовий діапазон років у підписі покоління (форма бекенду
 * `_YEAR_SUFFIX_RE`): «2017-2023», «2024 - ...», «(2024-...)», відкритий
 * кінець без другого року теж суфікс. Одиночний рік без дефісу суфіксом
 * не є - «Concept 2025» і «2025» лишаються як є.
 */
const YEAR_SUFFIX_RE =
  /\s*\(?\s*(?:19|20)\d{2}\s*(?:-|\.\.\.)\s*(?:(?:19|20)\d{2})?\s*(?:\.\.\.)?\s*\)?\s*$/;

/** Голий діапазон років без назви: «2025 - ...», «2015 - 2021», «2027...» */
const BARE_RANGE_RE =
  /^\s*\(?\s*((?:19|20)\d{2})\s*(?:-|\.\.\.)\s*((?:19|20)\d{2})?\s*(?:\.\.\.)?\s*\)?\s*$/;

/**
 * Канонічний ключ покоління для порівнянь на вітрині: одна сутність не повинна
 * показуватись двома формами («Classic» і «Classic 2017-2023», «TEST» і
 * «TEST 2025 - ...», «Highland» і «Highland (2024-...)»). Відкидаємо хвостовий
 * діапазон років, лишаючи назву. Голий діапазон без назви («2025 - ...»)
 * згортаємо в компактний ключ «2025-...»: «2025-», «2025 - ...» і «2025...» -
 * один і той самий відкритий період, а «2025» (без дефісу) лишається окремим
 * значенням і з періодом не збігається. Роки при цьому нікуди не зникають з
 * підписів, де вони дані вузлом каталогу, - ключ потрібен лише для
 * дедуплікації й зіставлення.
 */
export const normalizeGenerationKey = (generation?: string | null): string => {
  const raw = (generation || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const stripped = raw.replace(YEAR_SUFFIX_RE, '').trim().replace(/\(+$/, '').trim();
  if (stripped) return stripped;
  const bare = raw.match(BARE_RANGE_RE);
  if (bare) return `${bare[1]}-${bare[2] || '...'}`;
  return raw;
};

export const isBaseGeneration = (generation?: string | null): boolean =>
  BASE_GENERATIONS.includes(normalizeGenerationKey(generation));

/** Ключі поколінь рівні, якщо обидва не порожні і збігаються після нормалізації */
export const generationKeysMatch = (
  a?: string | null,
  b?: string | null
): boolean => {
  const ka = normalizeGenerationKey(a);
  const kb = normalizeGenerationKey(b);
  return Boolean(ka && kb && ka === kb);
};

/** Нормалізована назва моделі для зіставлення («Tesla Model 3» = «Model 3») */
export const normalizeModelName = (model?: string | null): string =>
  (model || '')
    .trim()
    .toLowerCase()
    .replace(/^tesla\s+/, '')
    .replace(/\s+/g, ' ');

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Короткий ключ покоління для параметра `generation` у каталозі схем:
 * каталог порівнює значення дослівно з `generations` опції (короткі імена
 * «Palladium», «Highland»), тож повна мітка «Palladium 2021-2025» або
 * «Model S Palladium 2021-2025» там не розпізнається і вибір скидається.
 * Знімаємо префікс моделі (з необовʼязковим «Tesla») і хвостовий діапазон
 * років, зберігаючи регістр назви.
 */
export const catalogGenerationKey = (
  generation?: string | null,
  model?: string | null
): string => {
  let value = (generation || '').trim().replace(/\s+/g, ' ');
  if (!value) return '';
  const modelName = (model || '').trim().replace(/\s+/g, ' ');
  if (modelName) {
    value = value
      .replace(new RegExp(`^(?:tesla\\s+)?${escapeRegExp(modelName)}\\s+`, 'i'), '')
      .trim();
  }
  const stripped = value.replace(YEAR_SUFFIX_RE, '').trim().replace(/\(+$/, '').trim();
  return stripped || value;
};

/** Перший рік у назві або мітці (початок редакції), або null, якщо року немає */
export const titleStartYear = (value?: string | null): number | null => {
  const match = (value || '').match(/(?:19|20)\d{2}/);
  return match ? Number(match[0]) : null;
};

export interface SchematicListItemLike {
  id?: number;
  title?: string;
  generation?: string;
  sort_order?: number | null;
}

/**
 * Порядок списку схем вузла на вітрині: `sort_order` лишається головним
 * (ручна черга редактора), а рік початку з назви - лише tie-break при
 * рівних `sort_order`, далі id для стабільності. Без tie-break пари
 * редакцій різних років («... (2016-2021)» і «... (2021-2025)») лежали
 * в одному списку у порядку створення, а не років.
 */
export const compareSchematicListItems = (
  a: SchematicListItemLike,
  b: SchematicListItemLike
): number => {
  const bySortOrder = (a.sort_order ?? 0) - (b.sort_order ?? 0);
  if (bySortOrder !== 0) return bySortOrder;
  const yearA = titleStartYear(a.title) ?? titleStartYear(a.generation);
  const yearB = titleStartYear(b.title) ?? titleStartYear(b.generation);
  if (yearA !== null && yearB !== null && yearA !== yearB) return yearA - yearB;
  return (a.id ?? 0) - (b.id ?? 0);
};
