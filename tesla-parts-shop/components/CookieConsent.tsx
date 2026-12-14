import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Cookie, X } from 'lucide-react';

const CONSENT_KEY = 'tesla_cookie_consent';

export const CookieConsent: React.FC = () => {
  const [isVisible, setIsVisible] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  useEffect(() => {
    try {
      const consent = localStorage.getItem(CONSENT_KEY);
      if (!consent) {
        // Затримка появи, щоб не блокувати перший рендер та метрики LCP
        const timer = setTimeout(() => {
          setIsVisible(true);
        }, 1200);
        return () => clearTimeout(timer);
      }
    } catch {
      // Якщо доступ до localStorage обмежено
    }
  }, []);

  const handleConsent = (type: 'all' | 'essential') => {
    setIsClosing(true);
    setTimeout(() => {
      try {
        localStorage.setItem(CONSENT_KEY, type);
      } catch (e) {
        console.error('Failed to save cookie consent', e);
      }

      // Синхронізація з GTM / Google Analytics Consent Mode
      if (typeof window !== 'undefined') {
        const w = window as unknown as { dataLayer?: unknown[] };
        w.dataLayer = w.dataLayer || [];
        w.dataLayer.push({
          event: 'cookie_consent_update',
          cookie_consent: type,
          analytics_storage: type === 'all' ? 'granted' : 'denied',
          ad_storage: type === 'all' ? 'granted' : 'denied',
        });
      }

      setIsVisible(false);
    }, 280);
  };

  if (!isVisible) return null;

  return (
    <aside
      role="region"
      aria-label="Повідомлення про файли cookie"
      className={`fixed bottom-4 left-4 right-4 sm:right-auto sm:max-w-md z-[80] transition-all duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
        isClosing
          ? 'opacity-0 translate-y-6 scale-95'
          : 'opacity-100 translate-y-0 scale-100'
      }`}
    >
      {/* Rune Liquid Glass White Card */}
      <div
        className="relative overflow-hidden rounded-2xl p-4 sm:p-5 border border-gray-200/90 bg-white/95 text-gray-900 shadow-2xl backdrop-blur-[28px] backdrop-saturate-[210%] backdrop-contrast-[108%]"
        style={{
          boxShadow:
            'inset 0 1px 1.5px rgba(255,255,255,0.95), inset 0 -1px 1.5px rgba(0,0,0,0.05), 0 20px 45px -10px rgba(0,0,0,0.18)',
        }}
      >
        <div className="relative flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-red-50 text-tesla-red border border-red-100 flex items-center justify-center shrink-0 shadow-xs">
            <Cookie size={19} className="text-tesla-red" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 mb-1">
              <h3 className="font-montserrat font-bold text-sm text-gray-950 tracking-tight flex items-center gap-1.5">
                <span>Файли cookie</span>
                <span className="text-xs font-manrope font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200/70">
                  Конфіденційність
                </span>
              </h3>
              <button
                type="button"
                onClick={() => handleConsent('essential')}
                className="text-gray-400 hover:text-gray-700 p-1.5 rounded-lg transition-colors cursor-pointer"
                title="Закрити"
                aria-label="Закрити"
              >
                <X size={15} />
              </button>
            </div>

            <p className="text-xs text-gray-600 font-manrope leading-relaxed mb-3.5">
              Ми використовуємо cookie для безпеки, збереження авто в гаражі,
              роботи кошика та покращення каталогу. Докладніше у нашій{' '}
              <Link
                to="/info/privacy-policy"
                className="text-tesla-red hover:text-red-700 underline underline-offset-2 transition-colors font-semibold"
              >
                Політиці конфіденційності
              </Link>.
            </p>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => handleConsent('all')}
                className="flex-1 sm:flex-initial px-4 py-2 bg-tesla-red hover:bg-red-700 active:scale-95 text-white font-montserrat font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer text-center"
              >
                Прийняти всі
              </button>
              <button
                type="button"
                onClick={() => handleConsent('essential')}
                className="flex-1 sm:flex-initial px-3.5 py-2 bg-gray-100 hover:bg-gray-200 active:scale-95 text-gray-800 border border-gray-200 font-manrope text-xs rounded-xl transition-all cursor-pointer text-center"
              >
                Тільки обовʼязкові
              </button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};

export default CookieConsent;
