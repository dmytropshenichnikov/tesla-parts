import React, { useEffect, useState } from 'react';
import { Subcategory } from '../types';
import { ChevronRight, Folder } from 'lucide-react';
import { Link } from 'react-router-dom';
import { thumbUrl, onThumbError } from '../utils/imageUrl';
import { mediaUrl } from '../utils/media';
import { api } from '../services/api';

interface SubcategoryCardProps {
  subcategory: Subcategory;
  to: string;
}

const SubcategoryCard: React.FC<SubcategoryCardProps> = ({
  subcategory,
  to,
}) => {
  // Картка показує максимум 192×108 CSS px - мініатюри 480px цілком досить
  const cardImage = mediaUrl(subcategory.image);
  const thumb = thumbUrl(cardImage);
  // Значок «Є схема»: схема прив'язана до цієї підкатегорії або її гілки
  const [hasSchematic, setHasSchematic] = useState(false);
  useEffect(() => {
    let alive = true;
    api.getSchematicCatalogCoverage().then((ids) => {
      if (alive) setHasSchematic(ids.has(Number(subcategory.id)));
    });
    return () => {
      alive = false;
    };
  }, [subcategory.id]);
  return (
    <Link
      to={to}
      className="h-full bg-white rounded-xl shadow-xs border border-gray-100 hover:shadow-md hover:border-gray-200 active:scale-[0.98] transition-shadow duration-200 ease-out cursor-pointer group overflow-hidden flex items-center p-3 sm:p-6 select-none"
      style={{ WebkitTapHighlightColor: 'transparent' }}
    >
      <div className="w-24 h-16 sm:w-48 sm:h-[108px] bg-white rounded-lg flex-shrink-0 overflow-hidden mr-3 sm:mr-6 flex items-center justify-center p-1">
        {subcategory.image && !/placeholder/i.test(subcategory.image) ? (
          /* object-contain: картинки в каталозі вже обрізані по малюнку, тому
             «cover» дорізав би сам малюнок - показуємо повністю */
          <img
            src={thumb || cardImage}
            srcSet={
              thumb ? `${thumb} 480w, ${cardImage} 1600w` : undefined
            }
            sizes="(min-width: 640px) 192px, 96px"
            alt={subcategory.name}
            width={300}
            height={300}
            onError={onThumbError(cardImage)}
            className="max-w-full max-h-full w-auto h-auto object-contain transition-transform duration-300 ease-out"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-gray-400">
            <Folder className="w-6 h-6 sm:w-10 sm:h-10" />
          </div>
        )}
      </div>

      <div className="flex-grow min-w-0">
        <h2 className="font-bold text-sm sm:text-lg text-gray-900 group-hover:text-tesla-red transition-colors pr-2 leading-tight">
          {subcategory.name}
        </h2>
        {subcategory.code && (
          <span className="text-xs sm:text-sm text-gray-600 bg-gray-100 px-2 py-0.5 rounded inline-block mt-1 sm:mt-2">
            {subcategory.code}
          </span>
        )}
        {hasSchematic && (
          <span
            data-testid={`subcategory-has-schematic-${subcategory.id}`}
            className="text-xs sm:text-sm text-tesla-red bg-red-50 px-2 py-0.5 rounded inline-block mt-1 sm:mt-2 ml-1"
          >
            Є схема
          </span>
        )}
      </div>

      <div className="text-gray-400 group-hover:text-tesla-red transition-all duration-200 flex-shrink-0 ml-2 group-hover:translate-x-1">
        <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />
      </div>
    </Link>
  );
};

export default SubcategoryCard;
