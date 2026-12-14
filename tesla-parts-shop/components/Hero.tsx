import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Car, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import { Category } from '../types';
import { Link } from 'react-router-dom';
import { slugify } from '../utils/slugify';
import { catalogModelForCar, useActiveCar } from '../utils/garageMatch';
import { HOME_H1 } from '../utils/seoTemplates';
import { mediaUrl, sizedMediaUrl } from '../utils/media';

interface HeroProps {}

/**
 * Категорії, які вже вбудував сервер у prerender-HTML (`window.__HOME_CATEGORIES__`).
 * Перший рендер React має збігатися з серверною розміткою плиток - інакше плитки
 * зникнуть біжучим запитом і сторінка дасть layout shift (CLS).
 */
const readServerCategories = (): Category[] => {
  if (typeof window === 'undefined') return [];
  const raw = (window as unknown as { __HOME_CATEGORIES__?: unknown }).__HOME_CATEGORIES__;
  return Array.isArray(raw) ? (raw as Category[]) : [];
};

const Hero: React.FC<HeroProps> = () => {
  const [categories, setCategories] = useState<Category[]>(readServerCategories);
  const activeCar = useActiveCar();
  const myModel = catalogModelForCar(activeCar);

  useEffect(() => {
    const fetchCategories = async () => {
      try {
        const data = await api.getCategories();
        setCategories(data);
      } catch (e) {
        console.error('Failed to fetch categories', e);
      }
    };
    fetchCategories();
  }, []);

  // Каталог підлаштовується під гараж: модель з гаража стає першою, щоб її
  // не доводилось щоразу шукати серед семи плиток.
  // Плитка-оболонка: у категорії немає підкатегорій, а її назва - це назва
  // базової моделі плюс покоління, яке вже живе вузлом усередині моделі.
  // Така плитка веде на порожню сторінку, тому не показуємо її.
  const visibleCategories = useMemo(() => {
    const names = categories.map((c) => c.name.trim().toLowerCase());
    return categories.filter((c) => {
      const own = c.name.trim().toLowerCase();
      const count = (c as { subcategories_count?: number }).subcategories_count ?? 0;
      if (count > 0) return true;
      return !names.some(
        (other) => other && other !== own && own.startsWith(other + ' ')
      );
    });
  }, [categories]);

  const orderedCategories = useMemo(() => {
    if (!myModel) return visibleCategories;
    const wanted = myModel.toLowerCase();
    const mine = visibleCategories.filter((c) => c.name.trim().toLowerCase() === wanted);
    if (mine.length === 0) return visibleCategories;
    const rest = visibleCategories.filter((c) => c.name.trim().toLowerCase() !== wanted);
    return [...mine, ...rest];
  }, [visibleCategories, myModel]);

  return (
    <div className="relative mb-0">
      <h1 className="text-2xl md:text-3xl font-bold text-center mb-1 text-tesla-dark">
        {HOME_H1}
      </h1>
      <p className="text-center text-sm md:text-base text-gray-500 mb-5 font-manrope">Оберіть модель вашого Tesla</p>
      {myModel && (
        <p className="text-center text-xs md:text-sm text-gray-500 -mt-3 mb-5 font-manrope">
          Ваше авто - <span className="font-semibold text-tesla-dark">{myModel}</span>. Воно вже перше в списку,
          а в товарах позначено те, що підходить саме вам.
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 md:gap-4 lg:gap-5">
        {orderedCategories.map((category, index) => {
          const isMine = Boolean(myModel) && category.name.trim().toLowerCase() === myModel.toLowerCase();
          // Плитка акуратного формату ~400 px завширшки
          const heroOriginal = mediaUrl(category.image);
          const heroImage = heroOriginal;
          const heroSrcSet = /\/static\//.test(heroOriginal)
            ? `${sizedMediaUrl(heroOriginal, 480)} 480w, ${heroOriginal} 900w`
            : undefined;
          return (
            <Link
              key={category.id}
              to={`/category/${slugify(category.name)}`}
              className={`group relative aspect-[16/9] w-full rounded-xl md:rounded-2xl overflow-hidden cursor-pointer shadow-sm hover:shadow-lg transition-all duration-300 ease-out active:scale-[0.98] border border-black/5 hover:border-black/10 ${
                isMine ? 'ring-2 ring-tesla-red ring-offset-2' : ''
              }`}
              style={{
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent group-hover:via-black/10 transition-all duration-300 z-10" />
              {heroImage && !/placeholder/i.test(heroImage) ? (
                <img
                  src={heroImage}
                  srcSet={heroSrcSet}
                  sizes="(min-width: 1024px) 33vw, 100vw"
                  alt={category.name}
                  width={800}
                  height={500}
                  fetchPriority={index < 2 ? 'high' : undefined}
                  loading={index < 2 ? 'eager' : 'lazy'}
                  decoding="async"
                  style={{ objectPosition: '50% 50%' }}
                  className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-gray-200 via-gray-100 to-gray-300 flex items-center justify-center" aria-hidden="true">
                  <Car size={44} className="text-gray-400" />
                </div>
              )}
              {isMine && (
                <span className="absolute top-2.5 left-2.5 z-20 inline-flex items-center gap-1 bg-tesla-red text-white text-[10px] md:text-[11px] font-bold font-montserrat uppercase tracking-wide px-2 md:px-2.5 py-0.5 md:py-1 rounded-full shadow-md">
                  <CheckCircle2 size={12} />
                  Ваше авто
                </span>
              )}
              <div className="absolute bottom-0 left-0 p-4 md:p-5 z-20 text-white w-full">
                <h2 className="text-lg md:text-xl font-bold mb-0.5 group-hover:translate-x-0.5 transition-transform duration-200">
                  {category.name}
                </h2>
                <div className="flex items-center gap-1.5 text-xs md:text-sm font-medium text-gray-200 group-hover:text-white transition-colors">
                  <span>Переглянути каталог</span>
                  <ArrowRight size={14} className="transition-transform duration-300 group-hover:translate-x-1" />
                </div>
              </div>
            </Link>
          );
        })}
      </div>
      {categories.length === 0 && (
        <div className="text-center text-gray-500 py-8">
          Завантаження категорій...
        </div>
      )}
    </div>
  );
};

export default Hero;
