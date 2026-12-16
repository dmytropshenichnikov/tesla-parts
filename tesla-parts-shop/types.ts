export enum Currency {
  UAH = 'UAH',
  USD = 'USD',
}

export interface Subcategory {
  id: number;
  name: string;
  code?: string;
  image?: string;
  /** Розміщення фото вузла: photo/none/left/right/top/bottom; відсутність - як зараз (фото зліва). */
  photo_placement?: string | null;
  category_id?: number;
  parent_id?: number | null;
  sort_order?: number;
  subcategories?: Subcategory[];
}

export interface Category {
  id: number;
  name: string;
  image?: string;
  sort_order?: number;
  meta_title?: string | null;
  meta_description?: string | null;
  seo_text?: string | null;
  subcategories?: Subcategory[];
}

export interface Product {
  id: string;
  /** Людиночитаний URL-сегмент: /product/<slug> */
  slug?: string | null;
  name: string;
  category: string; // Comma-separated list of categories (e.g., "Model 3, Model Y")
  subcategory_id?: number;
  subcategory_ids?: number[];
  priceUAH: number;
  priceUSD?: number;
  image: string;
  images?: string[];
  description: string;
  inStock: boolean;
  sort_order?: number;
  detail_number?: string;
  cross_number?: string;
  search_keywords?: string;
  is_popular?: boolean;
  part_type?: 'original' | 'analog' | null;
  pack_quantity?: number | null;
  meta_title?: string | null;
  meta_description?: string | null;
}

export interface StaticSeoRecord {
  id: number;
  slug: string;
  meta_title?: string | null;
  meta_description?: string | null;
}

export interface CartItem extends Product {
  quantity: number;
}

export interface NovaPostBranch {
  id: string;
  description: string;
}

export interface City {
  id: string;
  name: string;
  branches: NovaPostBranch[];
}

export enum PaymentMethod {
  IBAN = 'Оплата на рахунок ФОП',
  COD = 'Накладений платіж', // Cash on Delivery
}

export interface OrderData {
  items: CartItem[];
  totalUSD: number;
  customer: {
    firstName: string;
    lastName: string;
    phone: string;
  };
  delivery: {
    city: string;
    branch: string;
  };
  paymentMethod: PaymentMethod;
  createdAt: string;
  note?: string;
  promocode?: string;
}

export interface Page {
  id: number;
  slug: string;
  title: string;
  content: string;
  is_published: boolean;
  location: string;
}

export interface Review {
  id: number;
  image_url: string;
}

export interface HotspotVariant {
  id?: string;
  name: string;
  type?: 'original' | 'analog';
  condition?: 'used' | 'new';
  priceUAH: number;
  priceUSD: number;
  inStock: boolean;
  product_id?: string | null;
  /** Фото товару з каталогу (якщо варіант прив'язаний) */
  image?: string | null;
}

export interface SchematicHotspot {
  id: number;
  schematic_id: number;
  number: number;
  x: number;
  y: number;
  part_number?: string;
  name: string;
  product_id?: string | null;
  variants_json?: string;
  variants?: HotspotVariant[];
  product?: Product | null;
  sort_order?: number;
}

/**
 * Опція «Модель / Покоління» для схем. Формується бекендом із категорій
 * каталогу (`/schematics/model-options`) - тобто з тих самих категорій,
 * що й решта магазину.
 */
export interface SchematicModelOption {
  /** Назва категорії каталогу. */
  category: string;
  /** Картинка категорії (фото або SVG), яку адміністратор завантажив у каталозі. */
  image?: string | null;
  category_id: number;
  /** Значення, що зберігається у `schematic.model`. */
  model: string;
  generation: string;
  generations: string[];
  /** true - покоління визначене категорією (напр. «Model 3 Highland»). */
  pinned_generation: boolean;
  is_accessory: boolean;
  /** Чи показувати категорію в схемах (керується в адмінці → «Категорії») */
  show_in_schematics?: boolean;
  /** Вузли поколінь каталогу (Classic 2017-2023, Highland 2024-2027) */
  generation_nodes?: {
    name: string;
    label: string;
    code?: string;
    subcategory_id?: number | null;
    /** Id вузла-покоління дерева схем; null - покоління лише з текстів схем. */
    node_id?: number | null;
    year_start?: number | null;
    count: number;
    /** Фото покоління для меню схем (фото для схем або фото підкатегорії каталогу) */
    image?: string | null;
  }[];
  /** Схеми плоских розділів кореня моделі (не всередині жодного покоління) */
  flat_count?: number;
  schematics_count: number;
}

/** Підсистема всередині розділу схем (напр. «Защита днища и диффузор»). */
export interface SchematicSubsystem {
  subsystem: string;
  count: number;
  /** Картинка підкатегорії з каталогу (якщо адміністратор її завантажив). */
  image?: string | null;
  /** Розміщення фото вузла: photo/none/left/right/top/bottom; відсутність - як зараз (фото зліва). */
  photo_placement?: string | null;
  /** Повний шлях id вузлів дерева до цього вузла (для прямих посилань). */
  path_ids?: number[];
}

/** Розділ схем (напр. «НАРУЖНЫЕ КРЕПЛЕНИЯ») зі своїми підсистемами. */
export interface SchematicLevelItem {
  id: number;
  title: string;
  image_url?: string | null;
  hotspots_count?: number;
}

export interface SchematicSectionGroup {
  section: string;
  /** Картинка розділу - з однойменної підкатегорії каталогу. */
  image?: string | null;
  /** Розміщення фото вузла: photo/none/left/right/top/bottom; відсутність - як зараз (фото зліва). */
  photo_placement?: string | null;
  count: number;
  subsystems: SchematicSubsystem[];
}

/** Вузол дерева схем довільної глибини (відділ під поколінням → ... → листок). */
export interface SchematicTreeNode {
  id: number;
  name: string;
  count: number;
  image?: string | null;
  photo_placement?: string | null;
  sort_order?: number;
  children: SchematicTreeNode[];
}

/**
 * Використання деталі на схемі - для блоку «Є на схемах» на сторінці товару.
 */
/** Схема, що відповідає підкатегорії каталогу (для блоку «Схема цього вузла»). */
export interface SubcategorySchemeSummary {
  id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  image_url: string;
  hotspots_count: number;
  sort_order?: number;
}

export interface SchematicUsage {
  schematic_id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  number: number;
  part_number?: string | null;
  image_url?: string;
}

export interface SchematicMatchedPart {
  number: number;
  part_number?: string | null;
  name?: string | null;
  product_id?: string | null;
}

export interface SchematicSummary {
  /** Повний шлях вузлів дерева схем (без покоління), зверху вниз. */
  node_path?: string[];
  node_path_ids?: number[];
  id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  image_url: string;
  sort_order: number;
  created_at?: string;
  hotspots_count: number;
  /** Деталі, що збіглися з пошуковим запитом (показуємо причину пошуку). */
  matched_parts?: SchematicMatchedPart[];
}

export interface Schematic {
  node_path?: string[];
  node_path_ids?: number[];
  /** Шлях у меню схем за id вузлів (крихти й посилання ведуть саме в цю гілку). */
  menu_path?: {
    generation_node_id?: number | null;
    section_node_id?: number | null;
    subsystem_node_id?: number | null;
  } | null;
  id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  image_url: string;
  sort_order: number;
  created_at?: string;
  hotspots: SchematicHotspot[];
  image_width?: number | null;
  image_height?: number | null;
  /** Поворот полотна схеми в градусах: 0/90/180/270 або -90; відсутність - 0 (без повороту). */
  rotation_deg?: number | null;
}

export interface VinDecodeResult {
  vin: string;
  is_valid: boolean;
  make: string;
  model: string;
  generation: string;
  year: number;
  plant: string;
  drive: string;
  body_type: string;
  description: string;
}

export interface SavedCar {
  id: string;
  /** id у БД, коли авто прив'язане до акаунта (localStorage-гараж його не має). */
  serverId?: number;
  /** Чи це авто вибране для підбору (актуально для гаража в акаунті). */
  isActive?: boolean;
  vin?: string;
  plate?: string;
  model: string;
  generation: string;
  year: number;
  drive?: string;
  plant?: string;
  body_type?: string;
  description: string;
  savedAt?: string;
}

export interface PlateLookupResult {
  plate: string;
  vin: string;
  mark: string;
  model: string;
  year: number;
  is_tesla: boolean;
  tesla_specs?: VinDecodeResult | null;
  message?: string | null;
}

/** Дані головної, які вбудовує сервер у prerender-HTML (див. Hero.tsx). */
declare global {
  interface Window {
    __HOME_CATEGORIES__?: unknown;
    /** Дані категорії/підкатегорії з prerender-HTML; типізуються в місці читання
     *  (App.tsx readCategorySeed, SubcategoryScheme readSeedSchemes). */
    __CATEGORY_PAGE__?: unknown;
  }
}

export {};

export interface ProductReview {
  id: number;
  product_id: string;
  author: string;
  rating: number;
  text: string;
  created_at: string;
  sort_order: number;
  is_published: boolean;
}
