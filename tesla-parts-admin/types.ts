export interface Subcategory {
  id: number;
  name: string;
  code?: string;
  image?: string;
  /** Своє фото картки в меню «Схеми»; порожньо - фото каталогу */
  schematic_image?: string | null;
  /** Розміщення фото вузла: photo/none/left/right/top/bottom; відсутність - left. */
  photo_placement?: string | null;
  category_id: number;
  parent_id?: number | null;
  sort_order?: number;
  subcategories?: Subcategory[];
  products?: Product[];
}

export interface Category {
  id: number;
  name: string;
  image?: string;
  /** Своє фото картки в меню «Схеми»; порожньо - фото каталогу */
  schematic_image?: string | null;
  sort_order?: number;
  /** Чи показувати категорію в «Схемах запчастин (EPC)» */
  show_in_schematics?: boolean;
  meta_title?: string | null;
  meta_description?: string | null;
  seo_text?: string | null;
  subcategories: Subcategory[];
  products?: Product[];
}

export interface Product {
  id: string;
  name: string;
  category: string;
  subcategory_id?: number;
  subcategory_ids?: number[];
  priceUAH: number;
  image: string;
  images?: string[];
  description: string;
  inStock: boolean;
  sort_order?: number;
  detail_number?: string;
  priceUSD?: number;
  cross_number: string;
  search_keywords?: string;
  meta_title?: string;
  meta_description?: string;
  is_popular: boolean;
  part_type?: 'original' | 'analog' | null;
  pack_quantity?: number | null;
  created_at?: string;
}

export interface OrderItem {
  product_id: string;
  product_name?: string;
  product_image?: string;
  product_detail_number?: string;
  quantity: number;
  price_at_purchase: number;
}

export interface Order {
  id: number;
  customer_first_name: string;
  customer_last_name: string;
  customer_phone: string;
  delivery_city: string;
  delivery_branch: string;
  payment_method: string;
  totalUSD: number;
  totalUAH: number;
  created_at: string;
  status: string;
  ttn?: string; // Added TTN field
  note?: string; // Added note field
  items: OrderItem[];
}

export interface DashboardStats {
  totalRevenue: number;
  totalOrders: number;
  pendingOrders: number;
  lowStockItems: number;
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
}

export interface SchematicHotspot {
  id?: number;
  schematic_id?: number;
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
 * каталогу (`/schematics/model-options`), щоб не дублювати їх хардкодом.
 */
export interface SchematicModelOption {
  /** Назва категорії каталогу — саме її бачить адміністратор у списку. */
  category: string;
  category_id: number;
  /** Значення, яке зберігається у `schematic.model` (базова модель). */
  model: string;
  /** Покоління за замовчуванням для цієї категорії. */
  generation: string;
  /** Усі доступні покоління цієї категорії. */
  generations: string[];
  /** true — покоління жорстко визначене категорією і не потребує вибору. */
  pinned_generation: boolean;
  is_accessory: boolean;
  schematics_count: number;
  /** Фото моделі дерева схем (бекенд віддає у model-options). */
  image?: string;
  sort_order?: number;
  /** Вузли поколінь каталогу (Classic 2017-2023, Highland 2024-2027) */
  generation_nodes?: {
    name: string;
    label: string;
    /** Код вузла покоління, напр. '2017-2023' або '2025 - ...' (бекенд). */
    code?: string;
    subcategory_id?: number | null;
    node_id?: number | null;
    year_start?: number | null;
    count: number;
  }[];
  /** Схеми плоских розділів кореня моделі (не всередині жодного покоління) */
  flat_count?: number;
}

export interface SchematicSummary {
  id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  image_url: string;
  /** Вузол дерева схем, до якого прив'язана схема. null - не прив'язано. */
  schematic_node_id?: number | null;
  schematic_model_id?: number | null;
  /** Сумісність: бекенд кладе сюди той самий id вузла схем. */
  subcategory_id?: number | null;
  sort_order: number;
  created_at?: string;
  hotspots_count: number;
}

/**
 * Розділ схеми з каталогу: «КУЗОВ» і його підсистеми («ПЕРЕДНІЙ БАМПЕР»…).
 * Джерело — підкатегорії каталогу, щоб не було різнобою
 * «КУЗОВ» / «Кузов» / «кузов», який ламає навігацію по схемах.
 */
export interface SchematicSectionOption {
  section: string;
  subsystems: string[];
}

/** Категорія каталогу з її підкатегоріями — легке дерево одним запитом. */
export interface CatalogTreeCategory {
  id: number;
  name: string;
  sort_order: number;
  subcategories: Subcategory[];
}

export interface SchematicTreeNode extends Subcategory {
  model_id: number;
}

export interface SchematicTreeModel {
  id: number;
  name: string;
  image?: string;
  sort_order?: number;
  show_in_schematics?: boolean;
  nodes: SchematicTreeNode[];
}

export interface Schematic {
  id: number;
  title: string;
  model: string;
  generation: string;
  section: string;
  subsystem: string;
  /** Вузол дерева схем, до якого прив'язана схема. */
  schematic_node_id?: number | null;
  schematic_model_id?: number | null;
  subcategory_id?: number | null;
  image_url: string;
  sort_order: number;
  created_at?: string;
  hotspots: SchematicHotspot[];
  /** Поворот полотна схеми в градусах: 0/90/180/270 або -90; відсутність - 0. Координати хотспотів завжди в неповернутій системі. */
  rotation_deg?: number | null;
  image_width?: number | null;
  image_height?: number | null;
}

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

export interface ProductReviewQueueItem extends ProductReview {
  product_name: string;
  product_slug: string | null;
}

export interface ProductReviewQueue {
  items: ProductReviewQueueItem[];
  counts: { pending: number; published: number };
}
