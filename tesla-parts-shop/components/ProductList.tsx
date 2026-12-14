import React, { useMemo, useState } from 'react';
import { thumbUrl, onThumbError } from '../utils/imageUrl';
import { Product, Currency } from '../types';
import { ShoppingBag, AlertCircle, Copy, Check, Car, CheckCircle2 } from 'lucide-react';
import { DEFAULT_EXCHANGE_RATE_UAH_PER_USD } from '../constants';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AppContext';
import { Link, useNavigate } from 'react-router-dom';
import { getProductPartType } from '../utils/partType';
import { PartTypeBadge } from './PartTypeBadge';
import { catalogModelForCar, isProductCompatibleWithCar, useActiveCar } from '../utils/garageMatch';
import { mediaUrl } from '../utils/media';

interface ProductListProps {
  products: Product[];
  currency: Currency;
  uahPerUsd: number;
  onAddToCart: (product: Product) => void;
  title?: string;
  /** Модель, у якій зараз гортають каталог - передаємо далі, щоб на сторінці
   *  товару відкривалась схема саме цієї моделі, а не першої-ліпшої */
  browseModel?: string;
}

const ProductList: React.FC<ProductListProps> = ({
  products,
  currency,
  uahPerUsd,
  onAddToCart,
  browseModel,
  title,
}) => {
  const navigate = useNavigate();
  const { customerProfile } = useAuth();
  const activeCar = useActiveCar();
  const myModel = catalogModelForCar(activeCar);
  // «Показати тільки для мого авто» - вмикається вручну, щоб не ховати від
  // людини товари, які вона, можливо, шукає для іншої машини.
  const [onlyMyCar, setOnlyMyCar] = useState(false);

  const visibleProducts = useMemo(() => {
    if (!onlyMyCar || !activeCar) return products;
    return products.filter((p) => isProductCompatibleWithCar(p, activeCar));
  }, [products, onlyMyCar, activeCar]);

  const compatibleCount = useMemo(
    () => (activeCar ? products.filter((p) => isProductCompatibleWithCar(p, activeCar)).length : 0),
    [products, activeCar]
  );
  const effectiveRate =
    uahPerUsd > 0 ? uahPerUsd : DEFAULT_EXCHANGE_RATE_UAH_PER_USD;

  const getUsdPrice = (product: Product) => {
    if (product.priceUSD && product.priceUSD > 0) return product.priceUSD;
    if (product.priceUAH && product.priceUAH > 0 && effectiveRate > 0) {
      return product.priceUAH / effectiveRate;
    }
    return 0;
  };

  const getDiscountedPriceInfo = (product: Product) => {
    const usd = getUsdPrice(product);
    const originalAmount = currency === Currency.USD ? usd : usd * effectiveRate;
    let finalAmount = originalAmount;

    const discountType = customerProfile?.discount_type;
    const discountValue = customerProfile?.discount_value;

    if (discountType && discountValue) {
      if (discountType === 'percent') {
        finalAmount = originalAmount * (1 - discountValue / 100);
      } else if (discountType === 'usd') {
        const discountInCurrent = currency === Currency.UAH ? discountValue * effectiveRate : discountValue;
        finalAmount = Math.max(0, originalAmount - discountInCurrent);
      } else if (discountType === 'uah') {
        const discountInCurrent = currency === Currency.USD ? discountValue / effectiveRate : discountValue;
        finalAmount = Math.max(0, originalAmount - discountInCurrent);
      }
    }
    return { original: originalAmount, final: finalAmount };
  };

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedType, setCopiedType] = useState<'part' | null>(null);

  const handleCardClick = (e: React.MouseEvent, product: Product) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea')) {
      return;
    }
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      return;
    }
    navigate(`/product/${product.slug || product.id}`, {
      state: browseModel ? { browseModel } : undefined,
    });
  };

  const handleCopyPartNumber = (
    e: React.MouseEvent,
    partNum: string,
    productId: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    navigator.clipboard.writeText(partNum);
    setCopiedId(productId);
    setCopiedType('part');
    setTimeout(() => {
      setCopiedId(null);
      setCopiedType(null);
    }, 1800);
  };

  if (products.length === 0) {
    return (
      <div className="text-center py-20 bg-white rounded-lg shadow-sm">
        <div className="text-gray-400 mb-4 flex justify-center">
          <AlertCircle size={48} />
        </div>
        <h2 className="text-xl font-medium text-gray-900">
          Товарів не знайдено
        </h2>
        <p className="text-gray-500 mt-2">
          Спробуйте змінити параметри пошуку або обрати іншу категорію.
        </p>
      </div>
    );
  }

  return (
    <div className="py-8">
      {title ? (
        <h2 className="text-2xl font-bold mb-6 text-tesla-dark border-l-4 border-tesla-red pl-4">
          {title}
        </h2>
      ) : (
        // без видимого заголовка: прихований h2 лишає правильний порядок
        // рівнів (h1 -> h2 -> h3 у картках) - інакше Lighthouse фіксує
        // «Heading elements are not in a sequentially-descending order»
        <h2 className="sr-only">Товари</h2>
      )}

      {/* Каталог підлаштовується під гараж: показуємо, скільки позицій підходить
          саме цьому авто, і даємо одним кліком лишити тільки їх. */}
      {activeCar && products.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center gap-3 bg-white border border-gray-100 rounded-xl px-4 py-3 shadow-xs">
          <span className="inline-flex items-center gap-2 text-sm text-gray-600 font-manrope">
            <Car size={16} className="text-tesla-red" />
            Ваше авто: <span className="font-semibold text-tesla-dark">{myModel}</span>
            <span className="text-gray-400">•</span>
            підходить <span className="font-semibold text-emerald-700">{compatibleCount}</span> з {products.length}
          </span>
          <button
            type="button"
            onClick={() => setOnlyMyCar((v) => !v)}
            className={`ml-auto inline-flex items-center gap-2 text-xs font-montserrat font-bold px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
              onlyMyCar
                ? 'bg-tesla-red text-white border-tesla-red hover:bg-red-700'
                : 'bg-white text-gray-700 border-gray-200 hover:border-tesla-red hover:text-tesla-red'
            }`}
          >
            {onlyMyCar ? 'Показати всі товари' : 'Тільки для мого авто'}
          </button>
        </div>
      )}

      {onlyMyCar && visibleProducts.length === 0 && (
        <div className="text-center py-14 bg-white rounded-lg shadow-sm border border-gray-100">
          <div className="text-gray-400 mb-3 flex justify-center">
            <Car size={40} />
          </div>
          <h3 className="text-lg font-medium text-gray-900">Для {myModel} серед цих товарів нічого не позначено</h3>
          <p className="text-gray-500 mt-2 text-sm">
            Покажіть усі товари - серед них є універсальні позиції, які теж можуть підійти.
          </p>
          <button
            type="button"
            onClick={() => setOnlyMyCar(false)}
            className="mt-4 inline-flex items-center gap-2 text-xs font-montserrat font-bold px-4 py-2 rounded-lg bg-tesla-red text-white hover:bg-red-700 transition-colors cursor-pointer"
          >
            Показати всі товари
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-6">
        {visibleProducts.map((product, index) => {
          const { original, final } = getDiscountedPriceInfo(product);
          const partType = getProductPartType(product);

          // Clean title: remove part number prefix if it is already displayed
          let cleanName = product.name;
          if (product.detail_number && cleanName.toLowerCase().startsWith(product.detail_number.toLowerCase())) {
            cleanName = cleanName.substring(product.detail_number.length).replace(/^[\s\-:]+/, '');
          }

          // Parse categories / car models into badges
          const models = product.category
            ? product.category
                .split(',')
                .map((m) => m.trim())
                .filter(Boolean)
            : [];

          // Чи підходить цей товар до авто з гаража
          const fitsMyCar = isProductCompatibleWithCar(product, activeCar);
          const myCarModel = myModel.toLowerCase();

          // Cross numbers preview
          const crossNumbers = product.cross_number
            ? product.cross_number
                .split(',')
                .map((c) => c.trim())
                // Бекенд часом зберігає літерал «null» - поле порожнє, не печатаємо
                .filter(
                  (c) =>
                    Boolean(c) &&
                    !['null', 'undefined', 'none', '-'].includes(c.toLowerCase())
                )
            : [];

          // Мініатюра 480px для сітки: повний 1600px файл потрібен лише
          // на сторінці товару і для зуму (srcset сам підбере потрібний).
          const cardImage = mediaUrl(product.image);
          const thumb = thumbUrl(cardImage);

          return (
            <div
              key={product.id}
              onClick={(e) => handleCardClick(e, product)}
              className="bg-white rounded-2xl shadow-xs hover:shadow-md active:scale-[0.99] transition-shadow duration-200 ease-out border border-gray-100 flex flex-col cursor-pointer group overflow-hidden select-text"
              style={{
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {/* Product Photo & Stock Badge */}
              <Link
                to={`/product/${product.slug || product.id}`}
                state={browseModel ? { browseModel } : undefined}
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                className="relative w-full aspect-square bg-[#fbfbfb] p-3 flex items-center justify-center overflow-hidden border-b border-gray-50 cursor-pointer block"
              >
                <img
                  src={thumb || cardImage}
                  srcSet={
                    thumb
                      ? `${thumb} 480w, ${cardImage.replace(/\.webp$/i, '-720.webp')} 720w, ${cardImage} 1600w`
                      : undefined
                  }
                  sizes="(min-width: 1280px) 380px, (min-width: 768px) 32vw, 45vw"
                  alt={product.name}
                  width={300}
                  height={300}
                  loading="lazy"
                  draggable={false}
                  onError={onThumbError(cardImage)}
                  className="max-h-full max-w-full object-contain transition-transform duration-300 pointer-events-none"
                />
                
                {/* Badges on photo: Stock status & Part type together in one corner */}
                <div className="absolute top-2 left-2 right-2 z-10 pointer-events-none flex flex-wrap items-center gap-1">
                  {product.inStock ? (
                    <span className="inline-flex items-center gap-1 bg-emerald-600/90 backdrop-blur-xs text-white text-[10px] font-semibold px-2 py-0.5 rounded-full shadow-xs">
                      <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
                      В наявності
                    </span>
                  ) : (
                    <span className="inline-flex items-center bg-gray-700/90 backdrop-blur-xs text-gray-200 text-[10px] font-medium px-2 py-0.5 rounded-full shadow-xs">
                      Під замовлення
                    </span>
                  )}

                  {partType && (
                    <PartTypeBadge type={partType} variant="floating" size="sm" />
                  )}
                </div>
              </Link>

              {/* Product Information */}
              <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between select-text cursor-default">
                <div>
                  {/* Car Models Tags */}
                  {models.length > 0 && (
                    <div className="flex flex-wrap gap-1 mb-2 select-text">
                      {fitsMyCar && (
                        <span className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold px-1.5 py-0.5 rounded select-text">
                          <CheckCircle2 size={11} />
                          Ваше авто
                        </span>
                      )}
                      {models.map((model, idx) => (
                        <span
                          key={idx}
                          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded select-text ${
                            activeCar && model.trim().toLowerCase() === myCarModel
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {model}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Full Product Title (Selectable & clickable) */}
                  <h3 className="font-medium text-xs sm:text-sm text-gray-900 leading-snug group-hover:text-tesla-red transition-colors mb-2 select-text">
                    <Link
                      to={`/product/${product.slug || product.id}`}
                      state={browseModel ? { browseModel } : undefined}
                      draggable={false}
                      onDragStart={(e) => e.preventDefault()}
                      className="hover:text-tesla-red select-text"
                    >
                      {cleanName}
                    </Link>
                  </h3>

                  {/* Part Numbers & Cross Block */}
                  {(product.detail_number || crossNumbers.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 mb-1 text-[11px] select-text">
                      {product.detail_number && (
                        <div
                          className="font-mono text-[10px] sm:text-[11px] font-semibold text-gray-800 bg-gray-100 border border-gray-200/80 px-1.5 py-0.5 rounded flex-shrink-0 flex items-center gap-1 select-text"
                          title="Номер деталі OEM"
                        >
                          <span className="select-text">#{product.detail_number}</span>
                          <button
                            type="button"
                            onClick={(e) =>
                              handleCopyPartNumber(
                                e,
                                product.detail_number!,
                                product.id
                              )
                            }
                            className="text-gray-400 hover:text-gray-700 p-0.5 rounded transition cursor-pointer"
                            title="Скопіювати артикул"
                          >
                            {copiedId === product.id && copiedType === 'part' ? (
                              <Check size={11} className="text-emerald-600 stroke-[2.5]" />
                            ) : (
                              <Copy size={10} />
                            )}
                          </button>
                        </div>
                      )}
                      {crossNumbers.length > 0 && (
                        <span
                          className="text-[10px] sm:text-[11px] font-mono text-gray-500 truncate select-text"
                          title={`Аналоги: ${crossNumbers.join(', ')}`}
                        >
                          Cross: {crossNumbers[0]}{crossNumbers.length > 1 ? ` (+${crossNumbers.length - 1})` : ''}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Price & Action Buttons */}
                <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between gap-2 select-text">
                  <div className="flex flex-col min-w-0 select-text">
                    {original > final && (
                      <span className="text-[11px] line-through text-gray-400 font-normal select-text">
                        {formatCurrency(original, currency)}
                      </span>
                    )}
                    <span className="text-base sm:text-lg font-bold text-tesla-dark tracking-tight whitespace-nowrap select-text">
                      {formatCurrency(final, currency)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onAddToCart(product);
                      }}
                      disabled={!product.inStock}
                      className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center flex-shrink-0 transition-all shadow-xs cursor-pointer ${
                        product.inStock
                          ? 'bg-tesla-red text-white hover:bg-red-700 active:scale-95 shadow-red-600/20'
                          : 'bg-gray-100 text-gray-300 cursor-not-allowed'
                      }`}
                      aria-label="Додати в кошик"
                      title={product.inStock ? "Додати в кошик" : "Немає в наявності"}
                    >
                      <ShoppingBag size={17} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default ProductList;
