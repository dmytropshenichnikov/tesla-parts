import React, { useState, useEffect, useMemo, useLayoutEffect, useRef, useCallback } from 'react';
import {
  Routes,
  Route,
  useNavigate,
  useLocation,
  useMatch,
  useParams,
  Navigate,
  Link,
} from 'react-router-dom';
import { useAuth } from './context/AppContext';
import { retryImport } from './utils/lazyImport';
import Header from './components/Header';
import CookieConsent from './components/CookieConsent';
import Hero from './components/Hero';
import SeasonalDecor from './components/SeasonalDecor';
import ProductList from './components/ProductList';
// Не потрібні на першому екрані головної - окремі чанки (менший стартовий JS).
const SubcategoryScheme = React.lazy(() =>
  retryImport(() => import('./components/SubcategoryScheme')).then((m) => ({
    default: m.SubcategoryScheme,
  }))
);
const CartDrawer = React.lazy(() =>
  retryImport(() => import('./components/CartDrawer'))
);
const SubcategoryCard = React.lazy(() =>
  retryImport(() => import('./components/SubcategoryCard'))
);
import { ReviewsPage } from './components/ReviewsPage';
const lazyNamed = (loader: () => Promise<Record<string, any>>, name: string) =>
  React.lazy(() =>
    retryImport(loader).then((m: any) => ({ default: m[name] }))
  );

// Важкі сторінки - окремі чанки (код-сплітинг): Lighthouse «unused JavaScript».
const Checkout = React.lazy(() =>
  retryImport(() => import('./components/Checkout'))
);
const ProductPage = lazyNamed(() => import('./components/ProductPage'), 'default');
const StaticPage = lazyNamed(() => import('./components/StaticPage'), 'default');
const SchemesCatalog = lazyNamed(() => import('./components/SchemesCatalog'), 'SchemesCatalog');
const SchematicView = lazyNamed(() => import('./components/SchematicView'), 'SchematicView');
const GaragePage = lazyNamed(() => import('./components/GaragePage'), 'GaragePage');
const Login = lazyNamed(() => import('./components/Login'), 'Login');
const Register = lazyNamed(() => import('./components/Register'), 'Register');
const Verify = lazyNamed(() => import('./components/Verify'), 'Verify');
const Profile = lazyNamed(() => import('./components/Profile'), 'Profile');
const ForgotPassword = lazyNamed(() => import('./components/ForgotPassword'), 'ForgotPassword');
const ResetPassword = lazyNamed(() => import('./components/ResetPassword'), 'ResetPassword');
import {
  Product,
  Currency,
  CartItem,
  Category,
  Subcategory,
  StaticSeoRecord,
  Page,
} from './types';
import { api } from './services/api';
import { CheckCircle, Instagram, Send, ArrowLeft, X, Search, Phone, Mail } from 'lucide-react';
import TeslaPartsCenterLogo from './components/ShopLogo';
import ViberIcon from './components/ViberIcon';
import { DEFAULT_EXCHANGE_RATE_UAH_PER_USD } from './constants';
import SeoHead from './components/SeoHead';
import { slugify } from './utils/slugify';
import { categoryMeta, subcategoryMeta } from './utils/seoTemplates';
import { trackAddToCart } from './utils/analytics';
import FloatingContactButton from './components/FloatingContactButton';
import { PageSkeleton, GridSkeleton, ProductSkeleton } from './components/Skeletons';

const CART_STORAGE_KEY = 'tesla-parts-cart';

// --- Helpers ---

const parseProductCategories = (value?: string | null) => {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};

const productMatchesCategory = (product: Product, categoryName: string) => {
  if (!categoryName) return false;
  return parseProductCategories(product.category).includes(categoryName);
};

const getPrimaryCategory = (value?: string | null) => {
  const categories = parseProductCategories(value);
  return categories.length > 0 ? categories[0] : '';
};

const getProductSubcategoryIds = (product: Product): number[] => {
  if (product.subcategory_ids && product.subcategory_ids.length > 0) {
    return product.subcategory_ids;
  }
  return product.subcategory_id ? [product.subcategory_id] : [];
};

const STATIC_PAGE_SLUGS = new Set([
  'about',
  'delivery',
  'returns',
  'faq',
  'contacts',
]);

const categoryContainsSubcategory = (
  subs: Subcategory[] | undefined,
  targetId: number
): boolean => {
  if (!subs) return false;
  for (const sub of subs) {
    if (sub.id === targetId) {
      return true;
    }
    if (
      sub.subcategories &&
      categoryContainsSubcategory(sub.subcategories, targetId)
    ) {
      return true;
    }
  }
  return false;
};

const findCategorySlugForSubcategory = (
  categories: Category[],
  targetId: number
): string | null => {
  for (const category of categories) {
    if (categoryContainsSubcategory(category.subcategories, targetId)) {
      return slugify(category.name);
    }
  }
  return null;
};

const compareBySortOrder = <
  T extends { sort_order?: number | null; id?: number },
>(
  a: T,
  b: T
) => {
  const orderDiff = (b.sort_order ?? 0) - (a.sort_order ?? 0);
  if (orderDiff !== 0) return orderDiff;
  if (a.id !== undefined && b.id !== undefined) {
    return a.id - b.id;
  }
  return 0;
};

const sortSubcategoryTreeData = (subs?: Subcategory[]): Subcategory[] => {
  if (!subs) return [];
  return [...subs].sort(compareBySortOrder).map((sub) => ({
    ...sub,
    subcategories: sortSubcategoryTreeData(sub.subcategories),
  }));
};

const sortCategoryTreeData = (cats: Category[]): Category[] => {
  return [...cats].sort(compareBySortOrder).map((cat) => ({
    ...cat,
    subcategories: sortSubcategoryTreeData(cat.subcategories),
  }));
};

const getInitialCart = (): CartItem[] => {
  if (typeof window === 'undefined') return [];
  try {
    const stored = localStorage.getItem(CART_STORAGE_KEY);
    if (stored) {
      const parsed: CartItem[] = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Failed to load cart from storage', err);
  }
  return [];
};

const getProductUsdPrice = (product: Product, rate: number): number => {
  if (product.priceUSD && product.priceUSD > 0) {
    return product.priceUSD;
  }
  if (product.priceUAH && product.priceUAH > 0 && rate > 0) {
    return product.priceUAH / rate;
  }
  return 0;
};

const ScrollToTop = () => {
  // Реагуємо і на зміну шляху, і на зміну параметрів: кроки в схемах
  // (авто → розділ → підсистема) живуть саме в query, і без цього сторінка
  // «відкривалась знизу», бо браузер зберігав стару позицію прокрутки.
  const { pathname, search } = useLocation();

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  useLayoutEffect(() => {
    // Скролимо вгору ОДРАЗУ при зміні кроку - і більше нічого. Раніше тут були
    // відкладені таймери (150/400/800мс), які смикали сторінку вгору ВЖЕ ПІСЛЯ
    // того, як користувач почав скролити новий крок («скаче вгору під час скролу»).
    // scrollRestoration='manual' (вище) вже прибирає відновлення старої позиції,
    // тож повторні смикання не потрібні: контент довантажується вниз.
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname, search]);

  return null;
};

// --- Main App Component ---

interface SeededCategorySeed {
  path: string;
  category: { id: number; name: string; image?: string; subcategories?: unknown[] };
}

/**
 * Категорія, яку бекенд уже вбудував у HTML (`window.__CATEGORY_PAGE__`).
 *
 * Навіщо: раніше сторінка категорії чекала на /api/categories/, бо шукала
 * категорію в щойно завантаженому списку. Поки відповіді не було - показувався
 * скелет, і перший товар (LCP) малювався аж на ~0.7-1.0 с. З посівом React
 * рендерить сітку одразу після монтування.
 */
function seededCategoryFor(pathname: string): SeededCategorySeed['category'] | null {
  try {
    const raw = (window as unknown as { __CATEGORY_PAGE__?: SeededCategorySeed })
      .__CATEGORY_PAGE__;
    if (!raw || raw.path !== pathname || !raw.category) return null;
    return raw.category;
  } catch {
    return null;
  }
}

const App: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const categoryMatchWithSub = useMatch('/category/:slug/sub/:subId');
  const categoryMatchBase = useMatch('/category/:slug');
  const categoryMatch = categoryMatchWithSub ?? categoryMatchBase;
  const [searchQuery, setSearchQuery] = useState('');

  // Data State
  const [categories, setCategories] = useState<Category[]>([]);
  const [headerPages, setHeaderPages] = useState<Page[]>([]);
  const [loading, setLoading] = useState(true);

  // Cart & Settings
  const [cart, setCart] = useState<CartItem[]>(() => getInitialCart());
  const [isCartOpen, setIsCartOpen] = useState(false);
  // Чанк кошика вантажимо лише при першому відкритті: на головній він не потрібен.
  const [isCartMounted, setIsCartMounted] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [currency, setCurrency] = useState<Currency>(Currency.UAH);
  const [uahPerUsd, setUahPerUsd] = useState(DEFAULT_EXCHANGE_RATE_UAH_PER_USD);
  // Чи вже прийшов курс з бекенду: checkout-події не мають рахувати суму
  // за fallback-курсом 40, поки реальний 48.5 ще вантажиться.
  const [rateReady, setRateReady] = useState(false);
  const [socialLinks, setSocialLinks] = useState({
    instagram: '',
    telegram: '',
    viber: '',
  });
  const [contactInfo, setContactInfo] = useState({
    email: '',
    phone: '',
    footerDescription: '',
    footerText: '',
  });
  const [staticSeo, setStaticSeo] = useState<Record<string, StaticSeoRecord>>(
    {}
  );

  const { isCustomerLoggedIn, customerProfile } = useAuth();
  const [hasMergedCart, setHasMergedCart] = useState(false);

  useEffect(() => {
    if (isCustomerLoggedIn && customerProfile && !hasMergedCart) {
      const serverCartStr = customerProfile.cart_data;
      if (serverCartStr) {
        try {
          const serverCart = JSON.parse(serverCartStr);
          setCart((prev) => {
            const merged = [...prev];
            serverCart.forEach((serverItem: CartItem) => {
              const existing = merged.find((i) => i.id === serverItem.id);
              if (existing) {
                existing.quantity += serverItem.quantity;
              } else {
                merged.push(serverItem);
              }
            });
            return merged;
          });
        } catch (e) {}
      }
      setHasMergedCart(true);
    }
    if (!isCustomerLoggedIn) {
      setHasMergedCart(false);
    }
  }, [isCustomerLoggedIn, customerProfile, hasMergedCart]);

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
      if (isCustomerLoggedIn && hasMergedCart) {
        const timer = setTimeout(() => {
          api
            .updateProfile({ cart_data: JSON.stringify(cart) })
            .catch(() => {});
        }, 500);
        return () => clearTimeout(timer);
      }
    } catch (err) {
      console.warn('Failed to persist cart', err);
    }
  }, [cart, isCustomerLoggedIn, hasMergedCart]);

  useEffect(() => {
    const loadData = async () => {
      try {
        const headerPageSlugs = [
          'about',
          'delivery',
          'returns',
          'contacts',
          'faq',
          'terms-of-service',
          'privacy-policy',
        ];
        // Таймаут страхування: зависле зʼєднання не повинно тримати
        // сторінку категорій у віічному завантаженні.
        const dataTimeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('load timeout')), 20000)
        );
        const [categoriesData, socialLinksData, pagesData] = await Promise.race([
          Promise.all([
            api.getCategories(),
            api.getSocialLinks(),
            api.getPagesBySlugs(headerPageSlugs),
          ]),
          dataTimeout,
        ]);

        const sortedCats = sortCategoryTreeData(categoriesData);
        setCategories(sortedCats);
        setSocialLinks(socialLinksData);
        setHeaderPages(pagesData);

        // Картинки першого екрана вже є в prerender-HTML з preload-хінтом.
        // Додатковий new Image() тут лише дублював ті самі файли (окремо з
        // api.*) і затримував зняття скелетонів.
      } catch (e) {
        console.error('Failed to load data', e);
      } finally {
        setLoading(false);
      }
    };
    loadData();
  }, []);

  useEffect(() => {
    const fetchRate = async () => {
      try {
        const value = await api.getSetting('exchange_rate');
        const parsed = value ? parseFloat(value) : NaN;
        if (!Number.isNaN(parsed) && parsed > 0) {
          setUahPerUsd(parsed);
        }
      } catch (e) {
        console.error('Failed to load exchange rate', e);
      } finally {
        setRateReady(true);
      }
    };
    fetchRate();
  }, []);

  useEffect(() => {
    const loadContactInfo = async () => {
      const fetchSetting = async (key: string) => {
        try {
          const value = await api.getSetting(key);
          return value || '';
        } catch {
          return '';
        }
      };
      const [email, phone, footerDescription, footerText] = await Promise.all([
        fetchSetting('contact_email'),
        fetchSetting('contact_phone'),
        fetchSetting('footer_description'),
        fetchSetting('footer_text'),
      ]);
      setContactInfo({
        email,
        phone,
        footerDescription,
        footerText,
      });
    };
    loadContactInfo();
  }, []);

  useEffect(() => {
    const loadStaticSeo = async () => {
      try {
        const records = await api.getStaticSeo();
        const map: Record<string, StaticSeoRecord> = {};
        records.forEach((record) => {
          map[record.slug] = record;
        });
        setStaticSeo(map);
      } catch (e) {
        console.error('Failed to load SEO metadata', e);
      }
    };
    loadStaticSeo();
  }, []);

  const addToCart = (product: Product) => {
    // Deliberately before setCart and outside its callback: React may run an
    // updater more than once, while an event handler runs once per click.
    trackAddToCart(
      product,
      uahPerUsd > 0 ? uahPerUsd : DEFAULT_EXCHANGE_RATE_UAH_PER_USD
    );
    setCart((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.id === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [...prev, { ...product, quantity: 1 }];
    });
  };

  const updateQuantity = (id: string, delta: number) => {
    setCart((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          return { ...item, quantity: Math.max(1, item.quantity + delta) };
        }
        return item;
      })
    );
  };

  const removeItem = (id: string) => {
    setCart((prev) => prev.filter((item) => item.id !== id));
  };

  const clearCart = () => setCart([]);

  const cartTotalUSD = useMemo(() => {
    const effectiveRate =
      uahPerUsd > 0 ? uahPerUsd : DEFAULT_EXCHANGE_RATE_UAH_PER_USD;
    return cart.reduce((sum, item) => {
      const priceUSD = getProductUsdPrice(item, effectiveRate);
      return sum + priceUSD * item.quantity;
    }, 0);
  }, [cart, uahPerUsd]);

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const previousPathRef = React.useRef<string | null>(null);
  const lastPathRef = React.useRef(location.pathname + location.search);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const queryFromUrl = params.get('q') || '';
    if (location.pathname === '/search') {
      setSearchQuery(queryFromUrl);
    } else {
      setSearchQuery('');
    }
  }, [location]);

  useEffect(() => {
    const current = location.pathname + location.search;
    if (current !== lastPathRef.current) {
      previousPathRef.current = lastPathRef.current;
      lastPathRef.current = current;
    }
  }, [location.pathname, location.search]);

  const handleSearch = (query: string) => {
    const q = query.trim();
    if (!q) return;
    const targetSearch = `?q=${encodeURIComponent(q)}`;
    if (location.pathname !== '/search' || location.search !== targetSearch) {
      if (location.pathname !== '/search') {
        window.scrollTo(0, 0);
      }
      navigate(`/search${targetSearch}`);
    }
  };

  /**
   * Каталог: запит пошуку живе в URL (`/search?q=…`).
   * Так посиланням на знайдені деталі можна поділитись, а перезавантаження
   * сторінки не губить результати. Синхронізуємо лише коли змінився САМ URL,
   * щоб не «відкочувати» те, що людина набирає в полі.
   */
  const appliedUrlQueryRef = useRef<string | null>(null);
  useEffect(() => {
    if (location.pathname !== '/search') {
      appliedUrlQueryRef.current = null;
      return;
    }
    const urlQuery = new URLSearchParams(location.search).get('q') || '';
    if (appliedUrlQueryRef.current === urlQuery) return;
    appliedUrlQueryRef.current = urlQuery;
    setSearchQuery(urlQuery);
  }, [location.pathname, location.search]);

  const sortedCategories = useMemo(
    () => [...categories].sort(compareBySortOrder),
    [categories]
  );

  const currentCategorySlug = categoryMatch?.params?.slug;
  const currentCategory = useMemo(() => {
    if (!currentCategorySlug) return undefined;
    const fromList = sortedCategories.find(
      (c) => slugify(c.name) === currentCategorySlug
    );
    if (fromList) return fromList;
    // Категорія вже є в HTML від бекенда - не чекаємо на /api/categories/.
    const seeded = seededCategoryFor(location.pathname);
    if (seeded && slugify(seeded.name) === currentCategorySlug) {
      return { ...seeded, subcategories: [] } as unknown as (typeof sortedCategories)[number];
    }
    return undefined;
  }, [sortedCategories, currentCategorySlug, location.pathname]);

  const categoryRouteElement = currentCategory ? (
    <CategoryView
      // перестворення на зміну шляху: поіт читається лише при монтуванні
      key={location.pathname}
      category={currentCategory}
      currency={currency}
      uahPerUsd={uahPerUsd}
      addToCart={addToCart}
    />
  ) : loading ? (
    <PageSkeleton />
  ) : (
    <Navigate to="/" replace />
  );

  return (
    <div className="min-h-screen flex flex-col font-sans text-tesla-dark bg-[#f8fafc]">
      {/* main тримає щонайменше один екран: футер стартує НИЖЧЕ в'юпорта, тому
          поки API віддає дані, він не «стрибає» в кадр (Lighthouse CLS). */}
      <ScrollToTop />
      <Header
        cartCount={cartCount}
        cartTotalUSD={cartTotalUSD}
        currency={currency}
        uahPerUsd={uahPerUsd}
        categories={sortedCategories}
        setCurrency={setCurrency}
        onCartClick={() => {
          setIsCartMounted(true);
          setIsCartOpen(true);
        }}
        onSearch={handleSearch}
        socialLinks={socialLinks}
        phoneNumber={contactInfo.phone}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        headerPages={headerPages}
        isDrawerOpen={isDrawerOpen}
        onOpenDrawer={() => setIsDrawerOpen(true)}
        onCloseDrawer={() => setIsDrawerOpen(false)}
      />

      <main className="flex-grow container mx-auto px-4 py-8">
        {/* Лениві сторінки вантажаються окремими чанками → одразу каркас сторінки */}
        <React.Suspense fallback={<PageSkeleton />}>
        <Routes>
            <Route
              path="/"
              element={
                <HomeView
                  currency={currency}
                  uahPerUsd={uahPerUsd}
                  addToCart={addToCart}
                  showHero={!searchQuery}
                  seoRecord={staticSeo['home']}
                />
              }
            />
            <Route
              path="/search"
              element={
                <SearchView
                  currency={currency}
                  uahPerUsd={uahPerUsd}
                  addToCart={addToCart}
                  searchQuery={searchQuery}
                  seoRecord={staticSeo['search']}
                  onClearSearch={() => setSearchQuery('')}
                />
              }
            />
            <Route path="/schemes" element={<SchemesCatalog />} />
            <Route path="/garage" element={<GaragePage />} />
            <Route
              path="/schemes/:id"
              element={
                <SchematicView
                  currency={currency}
                  uahPerUsd={uahPerUsd}
                  onAddToCart={addToCart}
                />
              }
            />
            <Route path="/category/:slug" element={categoryRouteElement} />
            <Route
              path="/category/:slug/sub/:subId"
              element={categoryRouteElement}
            />
            <Route
              path="/product/:productId"
              element={
                <ProductDetailRoute
                  currency={currency}
                  uahPerUsd={uahPerUsd}
                  onAddToCart={addToCart}
                  categories={categories}
                  previousPath={previousPathRef.current}
                  socialLinks={socialLinks}
                  phoneNumber={contactInfo.phone}
                />
              }
            />
            <Route
              path="/checkout"
              element={
                <Checkout
                  cartItems={cart}
                  currency={currency}
                  uahPerUsd={uahPerUsd}
                  rateReady={rateReady}
                  totalUSD={cartTotalUSD}
                  onSuccess={() => {
                    clearCart();
                    navigate('/success');
                  }}
                />
              }
            />
            <Route path="/success" element={<SuccessView />} />
            <Route path="/reviews" element={<ReviewsPage />} />
            <Route
              path="/info/:slug"
              element={<StaticPageRoute seoRecords={staticSeo} />}
            />
            <Route path="/privacy-policy" element={<Navigate to="/info/privacy-policy" replace />} />
            <Route path="/terms-of-service" element={<Navigate to="/info/terms-of-service" replace />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/verify" element={<Verify />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </React.Suspense>
      </main>

      {/* ОНОВЛЕНИЙ ФУТЕР З ПОСИЛАННЯМИ (LINKS) ДЛЯ SEO */}
      <footer className="bg-tesla-dark text-gray-400 py-12 mt-auto">
        <div className="container mx-auto px-4 grid grid-cols-1 md:grid-cols-4 gap-8">
          <div>
            <div className="text-white text-xl font-bold mb-4 flex items-center gap-2">
              <TeslaPartsCenterLogo variant="light" />
            </div>
            <p className="text-sm">
              {contactInfo.footerDescription ||
                'Ваш надійний партнер у світі запчастин для електромобілів.'}
            </p>
          </div>
          <div>
            <h2 className="text-white font-bold mb-4">Навігація</h2>
            <ul className="space-y-2 text-sm">
              {sortedCategories.slice(0, 4).map((cat) => (
                <li key={cat.id}>
                  {/* ЗАМІНЕНО: button -> Link для індексації */}
                  <Link
                    to={`/category/${slugify(cat.name)}`}
                    className="hover:text-white flex items-center min-h-11"
                  >
                    {cat.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="text-white font-bold mb-4">Клієнтам</h2>
            <ul className="space-y-2 text-sm">
              {/* ЗАМІНЕНО: button -> Link для індексації */}
              <li>
                <Link to="/reviews" className="hover:text-white flex items-center min-h-11">
                  Відгуки
                </Link>
              </li>
              <li>
                <Link to="/info/delivery" className="hover:text-white flex items-center min-h-11">
                  Доставка та оплата
                </Link>
              </li>
              <li>
                <Link to="/info/returns" className="hover:text-white flex items-center min-h-11">
                  Повернення
                </Link>
              </li>
              <li>
                <Link to="/info/contacts" className="hover:text-white flex items-center min-h-11">
                  Контакти
                </Link>
              </li>
              <li>
                <Link to="/info/privacy-policy" className="hover:text-white flex items-center min-h-11">
                  Політика конфіденційності
                </Link>
              </li>
              <li>
                <Link to="/info/terms-of-service" className="hover:text-white flex items-center min-h-11">
                  Умови сервісу
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h2 className="text-white font-bold mb-4">Контакти</h2>
            <div className="mb-2">
              {(() => {
                const phone = contactInfo.phone || '+38 (099) 123-45-67';
                return (
                  <a
                    href={`tel:${phone.replace(/\s+/g, '')}`}
                    className="inline-flex items-center gap-1.5 text-sm font-mono text-gray-300 hover:text-white transition-colors"
                    title="Зателефонувати нам"
                    aria-label={`Зателефонувати: ${phone}`}
                  >
                    <Phone size={14} className="text-emerald-500 flex-shrink-0" />
                    <span>{phone}</span>
                  </a>
                );
              })()}
            </div>
            <div className="mb-2">
              {(() => {
                const email = contactInfo.email || 'info@teslaparts.ua';
                return (
                  <a
                    href={`mailto:${email}`}
                    className="inline-flex items-center gap-1.5 text-sm text-gray-300 hover:text-white transition-colors break-all"
                    title="Написати на email"
                    aria-label={`Написати на email: ${email}`}
                  >
                    <Mail size={14} className="text-emerald-500 flex-shrink-0" />
                    <span>{email}</span>
                  </a>
                );
              })()}
            </div>
            <div className="flex gap-4 mt-4 text-white">
              {socialLinks.instagram && (
                <a
                  href={socialLinks.instagram}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Instagram"
                  title="Instagram"
                  className="w-8 h-8 bg-gray-700 rounded-full flex items-center justify-center hover:bg-tesla-red transition cursor-pointer"
                >
                  <Instagram size={18} />
                </a>
              )}
              {socialLinks.telegram && (
                <a
                  href={socialLinks.telegram}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Telegram"
                  title="Telegram"
                  className="w-8 h-8 bg-gray-700 rounded-full flex items-center justify-center hover:bg-tesla-red transition cursor-pointer"
                >
                  <Send size={18} />
                </a>
              )}
              {socialLinks.viber && (
                <a
                  href={`viber://chat?number=${encodeURIComponent(socialLinks.viber)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Viber"
                  title="Viber"
                  className="w-8 h-8 bg-gray-700 rounded-full flex items-center justify-center hover:bg-tesla-red transition cursor-pointer"
                >
                  <ViberIcon size={18} color="currentColor" />
                </a>
              )}
            </div>
          </div>
        </div>
        <div className="container mx-auto px-4 mt-8 pt-8 border-t border-gray-800 text-center text-xs">
          {contactInfo.footerText ||
            '© 2024 TeslaPartsCenter. Всі права захищені.'}
        </div>
      </footer>

      {/* Floating Animated Quick Menu Trigger Button */}
      <FloatingContactButton
        isOpen={isDrawerOpen}
        onClick={() => setIsDrawerOpen(!isDrawerOpen)}
      />

      {/* Cookie Consent Notice (GDPR / Privacy Policy) */}
      <CookieConsent />

      {isCartMounted && (
        <React.Suspense fallback={null}>
          <CartDrawer
            isOpen={isCartOpen}
            onClose={() => setIsCartOpen(false)}
            items={cart}
            currency={currency}
            uahPerUsd={uahPerUsd}
            onUpdateQuantity={updateQuantity}
            onRemoveItem={removeItem}
            onCheckout={() => {
              setIsCartOpen(false);
              navigate('/checkout');
            }}
          />
        </React.Suspense>
      )}
    </div>
  );
};

// --- Sub-components ---

interface SuccessViewProps {}

const SuccessView: React.FC<SuccessViewProps> = () => {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  return (
    <>
      <SeoHead
        title="Замовлення успішно оформлено | TeslaPartsCenter"
        description="Дякуємо за покупку в TeslaPartsCenter. Менеджер зв’яжеться з вами для підтвердження."
      />
    <div className="flex flex-col items-center justify-center pt-20 pb-8 min-h-[80vh] animate-fade-in">
      <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center text-green-600 mb-6">
        <CheckCircle size={40} />
      </div>
      <h1 className="text-3xl font-bold text-center mb-4">
        Замовлення успішно оформлено!
      </h1>
      <p className="text-gray-600 mb-8 text-center max-w-md">
        Дякуємо за покупку. Наш менеджер зв'яжеться з вами найближчим часом для
        підтвердження деталей.
      </p>
      {/* ЗАМІНЕНО: button -> Link */}
      <Link
        to="/"
        className="bg-tesla-dark text-white px-8 py-3 rounded-md hover:bg-gray-800 transition inline-block text-center"
      >
        На головну
      </Link>
    </div>
    </>
  );
};

interface HomeViewProps {
  currency: Currency;
  uahPerUsd: number;
  addToCart: (product: Product) => void;
  showHero: boolean;
  seoRecord?: StaticSeoRecord;
}

const HomeView: React.FC<HomeViewProps> = ({
  currency,
  uahPerUsd,
  addToCart,
  showHero,
  seoRecord,
}) => {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchPopular = async () => {
      try {
        const data = await api.getProducts({ is_popular: true, limit: 8 });
        setProducts(data);
      } catch (e) {
        console.error('Failed to load popular products', e);
      } finally {
        setLoading(false);
      }
    };
    fetchPopular();
  }, []);

  const fallbackTitle = 'Tesla Parts Center | Магазин запчастин для Tesla';
  const fallbackDescription =
    'Популярні запчастини Tesla з гарантією якості та швидкою доставкою по Україні.';

  return (
    <>
      <SeoHead
        title={seoRecord?.meta_title}
        description={seoRecord?.meta_description}
        fallbackTitle={fallbackTitle}
        fallbackDescription={fallbackDescription}
      />
      {/* Герой з'являється одразу (категорії вже є з серверного HTML) -
          не чекаємо завантаження популярних товарів, бо тоді плитки стрибають */}
      {showHero && (
        <>
          <SeasonalDecor />
          <div className="w-full min-h-[180px] md:min-h-[240px] lg:min-h-[300px]">
            <Hero />
          </div>
        </>
      )}
      {loading ? (
        <div className="mt-8">
          <GridSkeleton count={8} />
        </div>
      ) : products.length > 0 ? (
        <div className="mt-8">
          <ProductList
            title="Популярні товари"
            products={products}
            currency={currency}
            uahPerUsd={uahPerUsd}
            onAddToCart={addToCart}
          />
        </div>
      ) : null}
    </>
  );
};

interface SearchViewProps {
  currency: Currency;
  uahPerUsd: number;
  addToCart: (product: Product) => void;
  searchQuery: string;
  seoRecord?: StaticSeoRecord;
  onClearSearch?: () => void;
}

const SearchView: React.FC<SearchViewProps> = ({
  currency,
  uahPerUsd,
  addToCart,
  searchQuery,
  seoRecord,
  onClearSearch,
}) => {
  const navigate = useNavigate();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const lastLoggedQueryRef = useRef<string>('');
  const logTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pendingLogRef = useRef<{ query: string; count: number } | null>(null);

  const flushPendingLog = useCallback(() => {
    if (pendingLogRef.current) {
      const { query, count } = pendingLogRef.current;
      const q = query.trim();
      if (
        q.length >= 3 &&
        lastLoggedQueryRef.current.toLowerCase() !== q.toLowerCase()
      ) {
        lastLoggedQueryRef.current = q;
        api.logSearchQuery(q, count);
      }
      pendingLogRef.current = null;
    }
  }, []);

  const handleClearAndReturn = () => {
    if (logTimerRef.current) clearTimeout(logTimerRef.current);
    pendingLogRef.current = null;
    if (onClearSearch) {
      onClearSearch();
    }
    navigate('/');
  };

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setProducts([]);
      return;
    }

    const fetchResults = async () => {
      setLoading(true);
      try {
        const data = await api.getProducts({ search: q });
        setProducts(data);

        // Queue search log if query is at least 3 chars with a 1500ms idle debounce
        if (q.length >= 3) {
          pendingLogRef.current = { query: q, count: data.length };
          if (logTimerRef.current) clearTimeout(logTimerRef.current);
          logTimerRef.current = setTimeout(() => {
            flushPendingLog();
          }, 1500);
        }
      } catch (e) {
        console.error('Search failed', e);
      } finally {
        setLoading(false);
      }
    };

    const timer = setTimeout(fetchResults, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, flushPendingLog]);

  // Flush any pending search log on unmount (e.g. clicking a product in search results or navigating)
  useEffect(() => {
    return () => {
      if (logTimerRef.current) clearTimeout(logTimerRef.current);
      flushPendingLog();
    };
  }, [flushPendingLog]);

  const normalizedQuery = searchQuery || 'запчастини';
  const fallbackTitle = `Пошук: ${normalizedQuery} | TeslaPartsCenter`;
  const fallbackDescription = `Результати пошуку "${normalizedQuery}" у TeslaPartsCenter. Знайдіть сумісні запчастини для свого авто.`;
  return (
    <div className="mt-4 sm:mt-6">
      <SeoHead
        title={seoRecord?.meta_title}
        description={seoRecord?.meta_description}
        fallbackTitle={fallbackTitle}
        fallbackDescription={fallbackDescription}
      />
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-200">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={handleClearAndReturn}
            className="p-2 -ml-2 text-gray-500 hover:text-tesla-red hover:bg-gray-100 rounded-xl transition-all duration-150 active:scale-90 cursor-pointer"
            title="Назад до каталогу"
          >
            <ArrowLeft size={20} />
          </button>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
            <span>Результати пошуку:</span>
            <span className="text-tesla-red font-extrabold">"{searchQuery}"</span>
          </h1>
          {!loading && (
            <span className="text-xs sm:text-sm font-medium bg-gray-100 text-gray-600 px-3 py-1 rounded-full">
              Знайдено: {products.length}
            </span>
          )}
        </div>

        <button
          onClick={handleClearAndReturn}
          className="inline-flex items-center gap-2 px-4 py-2 bg-gray-100 hover:bg-red-50 hover:text-tesla-red text-gray-700 text-sm font-medium rounded-xl transition-all duration-200 active:scale-95 cursor-pointer group border border-transparent hover:border-tesla-red/20 shadow-xs"
        >
          <X size={16} className="text-gray-500 group-hover:text-tesla-red transition-transform group-hover:rotate-90 duration-200" />
          <span>Закрити пошук</span>
        </button>
      </div>

      {loading ? (
        <GridSkeleton count={6} title={false} />
      ) : products.length > 0 ? (
        <ProductList
          products={products}
          currency={currency}
          uahPerUsd={uahPerUsd}
          onAddToCart={addToCart}
        />
      ) : (
        <div className="text-center py-16 px-4 bg-white rounded-2xl border border-gray-100 shadow-xs max-w-lg mx-auto my-8">
          <div className="w-16 h-16 mx-auto mb-4 bg-gray-100 rounded-full flex items-center justify-center text-gray-400">
            <Search size={30} />
          </div>
          <h3 className="text-lg font-bold text-gray-900 mb-2">Нічого не знайдено</h3>
          <p className="text-gray-500 text-sm mb-6">
            За запитом "{searchQuery}" товарів не знайдено. Перевірте номер деталі або скористайтеся каталогом.
          </p>
          <button
            onClick={handleClearAndReturn}
            className="inline-flex items-center gap-2 bg-tesla-red hover:bg-red-700 text-white px-6 py-3 rounded-xl font-medium text-sm transition-all duration-200 active:scale-95 cursor-pointer shadow-md"
          >
            <ArrowLeft size={16} />
            <span>Повернутися до каталогу</span>
          </button>
        </div>
      )}
    </div>
  );
};

interface CategoryViewProps {
  category: Category;
  currency: Currency;
  uahPerUsd: number;
  addToCart: (product: Product) => void;
}

interface CategorySeed {
  path: string;
  category: Category;
  products: Product[];
}

/**
 * Дані категорії, вбудовані бекендом у prerender-HTML (`window.__CATEGORY_PAGE__`).
 * Якщо вони відповідають поточному шляху - відображаємо їх одразу і НЕ робимо
 * запитів: вміст не змінюється після першого фарбування, тому сторінка не
 * стрибає (Lighthouse CLS на сторінках підкатегорій був 0.45).
 */
const readCategorySeed = (pathname: string): CategorySeed | null => {
  try {
    const raw = window.__CATEGORY_PAGE__ as CategorySeed | undefined;
    if (!raw || raw.path !== pathname || !Array.isArray(raw.products)) return null;
    return raw;
  } catch {
    return null;
  }
};

const CategoryView: React.FC<CategoryViewProps> = ({
  category,
  currency,
  uahPerUsd,
  addToCart,
}) => {
  const { subId } = useParams<{ subId?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const categorySlug = slugify(category.name);
  const selectedSubcategory = subId ? Number(subId) : null;
  const seed = useMemo(() => readCategorySeed(location.pathname), [location.pathname]);

  const [products, setProducts] = useState<Product[]>(seed?.products ?? []);
  const [loadingProducts, setLoadingProducts] = useState(!seed);

  // State for the full category tree (with subcategories)
  const [detailedCategory, setDetailedCategory] = useState<Category>(
    seed?.category ?? category
  );
  const [loadingCategory, setLoadingCategory] = useState(false);

  // Fetch full category details (subcategories) on mount or change
  useEffect(() => {
    if (seed) return; // поіт з HTML: дерево вже на місці
    const fetchDetails = async () => {
      setLoadingCategory(true);
      try {
        const fullData = await api.getCategory(category.id);
        // Sort the tree immediately
        const sorted = {
          ...fullData,
          subcategories: sortSubcategoryTreeData(fullData.subcategories),
        };
        setDetailedCategory(sorted);
      } catch (e) {
        console.error('Failed to fetch category details', e);
      } finally {
        setLoadingCategory(false);
      }
    };
    fetchDetails();
  }, [category.id, seed]);

  useEffect(() => {
    if (seed) return; // поіт з HTML: товари вже на місці
    const fetchProducts = async () => {
      setLoadingProducts(true);
      try {
        const filters: any = { category: categorySlug }; // use slug
        if (selectedSubcategory) {
          filters.subId = selectedSubcategory;
        }
        const data = await api.getProducts(filters);
        setProducts(data);
      } catch (e) {
        console.error('Failed to fetch category products', e);
      } finally {
        setLoadingProducts(false);
      }
    };
    fetchProducts();
  }, [categorySlug, selectedSubcategory, seed]);

  const findSubcategory = (
    subs: Subcategory[],
    targetId: number
  ): Subcategory | null => {
    if (!subs) return null;
    for (const sub of subs) {
      if (sub.id === targetId) {
        return sub;
      }
      if (sub.subcategories) {
        const found = findSubcategory(sub.subcategories, targetId);
        if (found) return found;
      }
    }
    return null;
  };

  const currentSubcategory = selectedSubcategory
    ? findSubcategory(detailedCategory.subcategories, selectedSubcategory)
    : null;

  // Покоління (верхній вузол гілки) для поточної підкатегорії: Highland, Juniper,
  // Classic тощо. Передаємо в блок схеми, щоб підпис і бейдж «базова» були
  // в контексті покоління, а не «Model 3 Стандартна».
  const generationOfSubcategory = (() => {
    if (!selectedSubcategory) return '';
    const walk = (subs: Subcategory[], target: number, rootName: string): string | null => {
      for (const sub of subs) {
        const name = rootName || sub.name;
        if (Number(sub.id) === Number(target)) return name;
        if (sub.subcategories) {
          const found = walk(sub.subcategories, target, name);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(detailedCategory.subcategories || [], selectedSubcategory, '') || '';
  })();

  const [branchGen, setBranchGen] = useState("");
  useEffect(() => {
    if (!selectedSubcategory || generationOfSubcategory) {
      setBranchGen("");
      return;
    }
    let cancelled = false;
    api
      .getSubcategoryGeneration(selectedSubcategory)
      .then((r) => {
        if (!cancelled) setBranchGen((r.generation || "").trim());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSubcategory, generationOfSubcategory]);
  const displayGeneration = generationOfSubcategory || branchGen;

  useEffect(() => {
    window.scrollTo(0, 0);
    // Only redirect if we have finished loading the category structure and still can't find the subcategory
    if (
      !loadingCategory &&
      selectedSubcategory &&
      !currentSubcategory &&
      detailedCategory.subcategories?.length > 0
    ) {
      navigate(`/category/${categorySlug}`, { replace: true });
    }
  }, [
    selectedSubcategory,
    currentSubcategory,
    navigate,
    categorySlug,
    loadingCategory,
    detailedCategory,
  ]);

  const getBackLink = (): string => {
    if (!selectedSubcategory) return '/';

    const findParent = (
      subs: Subcategory[],
      target: number,
      parent: number | null = null
    ): number | null => {
      if (!subs) return null;
      for (const sub of subs) {
        if (sub.id === target) {
          return parent;
        }
        if (sub.subcategories) {
          const result = findParent(sub.subcategories, target, sub.id);
          if (result !== null && result !== undefined) {
            return result;
          }
        }
      }
      return null;
    };

    const parentId = findParent(
      detailedCategory.subcategories,
      selectedSubcategory,
      null
    );
    if (parentId) {
      return `/category/${categorySlug}/sub/${parentId}`;
    } else {
      return `/category/${categorySlug}`;
    }
  };

  const getSelectedSubcategoryName = () => {
    if (!selectedSubcategory) return category.name;
    const found = findSubcategory(
      detailedCategory.subcategories,
      selectedSubcategory
    );
    return found?.name || category.name;
  };

  const subcategoriesToShow = useMemo(() => {
    // If loading, show nothing yet to avoid flicker
    if (loadingCategory) return [];

    const base = selectedSubcategory
      ? currentSubcategory?.subcategories || []
      : detailedCategory.subcategories;
    return sortSubcategoryTreeData(base);
  }, [
    selectedSubcategory,
    currentSubcategory,
    detailedCategory,
    loadingCategory,
  ]);

  // Категорія-оболонка (напр. «Model 3 Highland» після того, як підкатегорії
  // перенесли всередину «Model 3» як покоління) не має ні товарів, ні
  // підкатегорій. Ведемо на вузол покоління, щоб не показувати порожнечу.
  useEffect(() => {
    if (loadingCategory || loadingProducts || selectedSubcategory) return;
    const hasSubs = (detailedCategory.subcategories || []).length > 0;
    if (hasSubs || products.length > 0) return;

    const name = (detailedCategory.name || '').trim().toLowerCase();
    if (!name) return;
    let cancelled = false;

    (async () => {
      try {
        const all = await api.getCategories();
        const base = all
          .filter(
            (c) =>
              c.id !== detailedCategory.id &&
              name.startsWith((c.name || '').trim().toLowerCase() + ' ')
          )
          .sort((a, b) => (b.name || '').length - (a.name || '').length)[0];
        if (!base) return;
        const suffix = name.slice((base.name || '').trim().length).trim();
        const full = await api.getCategory(base.id);
        const node = (full.subcategories || []).find(
          (sub) => (sub.name || '').trim().toLowerCase() === suffix
        );
        if (node && !cancelled) {
          navigate(`/category/${slugify(base.name)}/sub/${node.id}`, { replace: true });
        }
      } catch {
        // не заважаємо показувати сторінку, якщо довідник недоступний
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    loadingCategory,
    loadingProducts,
    selectedSubcategory,
    detailedCategory,
    products.length,
    navigate,
  ]);

  // Поки підкатегорія ще не завантажена, НЕ показуємо назву моделі ("Model 3") -
  // інакше при переході по категоріях заголовок блимає моделлю і ріже око.
  const headingPending = Boolean(selectedSubcategory) && loadingCategory;
  const pageHeading = getSelectedSubcategoryName();
  const fallbackMeta = selectedSubcategory
    ? subcategoryMeta(pageHeading, category.name)
    : categoryMeta(category.name);

  const backLink = getBackLink();

  const loading = loadingProducts || loadingCategory;

  return (
    <div className="mt-8">
      <SeoHead
        // мета категорії - лише для неї самої, підкатегорії мають власний шаблон
        title={selectedSubcategory ? undefined : category.meta_title}
        description={selectedSubcategory ? undefined : category.meta_description}
        fallbackTitle={fallbackMeta.title}
        fallbackDescription={fallbackMeta.description}
      />
      <div className="flex items-center gap-3 mb-6 flex-wrap">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 min-h-11 rounded-full bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 hover:text-tesla-dark text-sm font-medium shadow-xs transition-all duration-200 hover:-translate-x-0.5 active:scale-95 group"
          title="На головну"
        >
          <ArrowLeft size={16} className="transition-transform duration-200 group-hover:-translate-x-1 text-gray-400 group-hover:text-tesla-dark" />
          <span>Головна</span>
        </Link>
        {selectedSubcategory && (
          <button
            onClick={() => {
              if (window.history.length > 1) {
                navigate(-1);
              } else {
                navigate(backLink);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 min-h-11 rounded-full bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 hover:text-tesla-dark text-sm font-medium shadow-xs transition-all duration-200 hover:-translate-x-0.5 active:scale-95 group cursor-pointer"
            title="Назад"
          >
            <ArrowLeft size={16} className="transition-transform duration-200 group-hover:-translate-x-1 text-gray-400 group-hover:text-tesla-dark" />
            <span>Назад</span>
          </button>
        )}
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-tesla-dark ml-1">
          {headingPending ? (
            <span
              className="inline-block h-7 w-44 sm:h-8 sm:w-52 rounded-md bg-gray-200/80 animate-pulse align-middle"
              aria-label="Завантаження"
            />
          ) : (
            pageHeading
          )}
        </h1>
        {/* Покоління не дублюємо червоною плашкою поруч із заголовком:
            воно вже є в самому заголовку (Juniper / Highland тощо). */}
      </div>

      {subcategoriesToShow.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-6 mb-8">
          {subcategoriesToShow.map((sub) => (
            <div key={sub.id}>
              <SubcategoryCard
                subcategory={sub}
                to={`/category/${categorySlug}/sub/${sub.id}`}
              />
            </div>
          ))}
        </div>
      )}

      {/* Схема цього вузла - якщо для підкатегорії вона існує */}
      {!loading && selectedSubcategory && (
        <SubcategoryScheme
          subcategoryId={selectedSubcategory}
          contextGeneration={displayGeneration}
          contextModel={detailedCategory.name}
        />
      )}

      {loading ? (
        <GridSkeleton count={8} title={false} />
      ) : (
        products.length > 0 && (
          <ProductList
            title={subcategoriesToShow.length > 0 ? 'Товари' : undefined}
            browseModel={category?.name}
            products={products}
            currency={currency}
            uahPerUsd={uahPerUsd}
            onAddToCart={addToCart}
          />
        )
      )}

      {!loading &&
        subcategoriesToShow.length === 0 &&
        products.length === 0 && (
          <p className="text-gray-500 italic">
            В цій категорії поки немає товарів чи підкатегорій.
          </p>
        )}

      {!loading && !selectedSubcategory && category.seo_text && (
        <section className="mt-12 bg-white rounded-xl shadow-xs border border-gray-100 p-4 sm:p-6 space-y-3 text-gray-600 leading-relaxed sm:text-justify hyphens-auto">
          {category.seo_text.split(/\n\s*\n/).map((paragraph, i) => (
            <p key={i}>{paragraph.trim()}</p>
          ))}
        </section>
      )}
    </div>
  );
};

const getProductBackUrl = (
  product: Product,
  categories: Category[],
  previousPath: string | null
): string => {
  if (previousPath) {
    return previousPath;
  }

  const subcategoryIds = getProductSubcategoryIds(product);
  if (subcategoryIds.length > 0) {
    const targetSubId = subcategoryIds[0];
    const categorySlug = findCategorySlugForSubcategory(
      categories,
      targetSubId
    );
    if (categorySlug) {
      return `/category/${categorySlug}/sub/${targetSubId}`;
    }
  }

  const primaryCategory = getPrimaryCategory(product.category);
  if (primaryCategory) {
    const slug = slugify(primaryCategory);
    return `/category/${slug}`;
  }

  return '/';
};

interface SeededProduct {
  path: string;
  product: unknown;
}

/**
 * Товар, який бекенд уже вбудував у HTML (`window.__PRODUCT__`).
 * Дає перший рендер без очікування /api/products/{id} - головне фото (LCP)
 * з'являється разом із бандлом, а не через 0.5-1 с.
 */
function readProductSeed(pathname: string): Product | null {
  try {
    const raw = (window as unknown as { __PRODUCT__?: SeededProduct }).__PRODUCT__;
    if (!raw || raw.path !== pathname || !raw.product) return null;
    return raw.product as Product;
  } catch {
    return null;
  }
}

interface ProductDetailRouteProps {
  currency: Currency;
  uahPerUsd: number;
  onAddToCart: (product: Product) => void;
  categories: Category[];
  previousPath: string | null;
  socialLinks?: { telegram?: string; viber?: string; instagram?: string };
  phoneNumber?: string;
}

const ProductDetailRoute: React.FC<ProductDetailRouteProps> = ({
  currency,
  uahPerUsd,
  onAddToCart,
  categories,
  previousPath,
  socialLinks,
  phoneNumber,
}) => {
  const { productId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const seed = useMemo(
    () => readProductSeed(location.pathname),
    [location.pathname]
  );
  const [product, setProduct] = useState<Product | null>(seed);
  const [loading, setLoading] = useState(!seed);
  const loadedProduct = useRef<Product | null>(seed);

  useEffect(() => {
    loadedProduct.current = product;
  }, [product]);

  useEffect(() => {
    const fetchProduct = async () => {
      if (!productId) return;
      // Поіт з HTML: товар уже на екрані, повторний запит не потрібен.
      if (seed && (seed.slug === productId || seed.id === productId)) return;
      // Після 301/заміни старого id на slug не робимо повторний запит.
      const current = loadedProduct.current;
      if (current && (current.slug === productId || current.id === productId)) {
        setProduct(current);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const data = await api.getProduct(productId);
        setProduct(data);
      } catch (e) {
        console.error('Failed to fetch product', e);
        setProduct(null);
      } finally {
        setLoading(false);
      }
    };
    fetchProduct();
  }, [productId, seed]);

  // Старий /product/prod-xxxx у браузері (клієнтська навігація) -> slug.
  // Серверні 301 обробляє backend prerender.
  useEffect(() => {
    if (!loading && product?.slug && productId !== product.slug) {
      navigate(`/product/${product.slug}`, {
        replace: true,
        state: location.state,
      });
    }
  }, [loading, product, productId, navigate, location.state]);

  useLayoutEffect(() => {
    if (!loading && product) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  }, [loading, product]);

  if (loading) {
    return <ProductSkeleton />;
  }

  if (!product) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <p className="text-gray-600 mb-4">Товар не знайдено.</p>
        {/* ЗАМІНЕНО: button -> Link */}
        <Link
          to="/"
          className="bg-tesla-dark text-white px-6 py-2 rounded-md hover:bg-gray-800 transition inline-block"
        >
          На головну
        </Link>
      </div>
    );
  }

  const backUrl = getProductBackUrl(product, categories, previousPath);

  return (
    <ProductPage
      product={product}
      currency={currency}
      uahPerUsd={uahPerUsd}
      onAddToCart={onAddToCart}
      backUrl={backUrl}
      socialLinks={socialLinks}
      phoneNumber={phoneNumber}
    />
  );
};

interface StaticPageRouteProps {
  seoRecords: Record<string, StaticSeoRecord>;
}

const StaticPageRoute: React.FC<StaticPageRouteProps> = ({ seoRecords }) => {
  const { slug } = useParams();
  if (!slug) {
    return <Navigate to="/" replace />;
  }
  return <StaticPage slug={slug} seo={seoRecords[slug]} />;
};

export default App;
