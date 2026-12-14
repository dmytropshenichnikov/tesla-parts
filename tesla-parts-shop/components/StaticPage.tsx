import React, { useState, useEffect } from 'react';
import { api } from '../services/api';
import SeoHead from './SeoHead';
import { StaticSeoRecord } from '../types';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

interface StaticPageProps {
  slug: string;
  seo?: StaticSeoRecord | null;
}

// Map of slugs to Ukrainian titles for fallback
const PAGE_TITLES: { [key: string]: string } = {
  about: 'Про нас',
  delivery: 'Доставка та оплата',
  returns: 'Повернення',
  faq: 'Часті питання',
  contacts: 'Контакти',
  'privacy-policy': 'Політика конфіденційності',
  'terms-of-service': 'Умови сервісу',
};

const StaticPage: React.FC<StaticPageProps> = ({ slug, seo }) => {
  const [page, setPage] = useState<{ title: string; content: string } | null>(
    null
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadPage = async () => {
      setLoading(true);
      try {
        const data = await api.getPage(slug);
        if (data && data.is_published) {
          setPage({ title: data.title, content: data.content });
        } else {
          setPage(null);
        }
      } catch (e) {
        console.error('Failed to load page', e);
        setPage(null);
      } finally {
        setLoading(false);
      }
    };
    loadPage();
  }, [slug]);

  if (loading) {
    return (
      <div className="py-12 max-w-4xl mx-auto px-4">
        <div className="flex justify-center py-20">
          <div className="w-8 h-8 border-4 border-tesla-red border-t-transparent rounded-full animate-spin"></div>
        </div>
      </div>
    );
  }

  const fallbackTitle = `${page?.title || PAGE_TITLES[slug] || 'TeslaPartsCenter'} | TeslaPartsCenter`;
  const rawContent = page?.content ? page.content.replace(/<[^>]+>/g, ' ') : '';
  const trimmedContent = rawContent.trim();
  const fallbackDescription =
    trimmedContent.length === 0
      ? 'TeslaPartsCenter - інтернет-магазин запчастин для Tesla.'
      : trimmedContent.length > 160
        ? `${trimmedContent.slice(0, 157).trimEnd()}...`
        : trimmedContent;

  const formattedContent = page?.content
    ? page.content.trim().startsWith('<')
      ? page.content
      : page.content.replace(/\n/g, '<br />')
    : '';

  return (
    <div className="py-8 sm:py-12 max-w-4xl mx-auto px-4">
      <SeoHead
        title={seo?.meta_title}
        description={seo?.meta_description}
        fallbackTitle={fallbackTitle}
        fallbackDescription={fallbackDescription}
      />

      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-sm p-6 sm:p-10">
        <h1 className="text-2xl sm:text-3xl font-bold text-gray-950 mb-6 font-montserrat">
          {page?.title || PAGE_TITLES[slug] || slug}
        </h1>

        {page ? (
          <div
            className="static-content text-gray-700 leading-relaxed font-manrope max-w-none"
            dangerouslySetInnerHTML={{
              __html: formattedContent,
            }}
          />
        ) : (
          <p className="text-gray-500 leading-relaxed font-manrope">
            Ця сторінка знаходиться в розробці.
          </p>
        )}
      </div>

      <div className="mt-6">
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 hover:text-gray-950 text-sm font-medium shadow-xs transition-all duration-200 active:scale-95 group"
        >
          <ArrowLeft size={16} className="transition-transform duration-200 group-hover:-translate-x-1 text-gray-400 group-hover:text-gray-950" />
          <span>Повернутись на головну</span>
        </Link>
      </div>
    </div>
  );
};

export default StaticPage;
