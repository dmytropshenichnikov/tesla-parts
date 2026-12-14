import React, { useMemo } from 'react';

/** Сніг по всьому сайту + ялинка в правому нижньому куті екрана.
 *  Нічого не перекриває: pointer-events:none, aria-hidden, без тексту.
 *  Увімкнено лише на головній; поважає prefers-reduced-motion. */
const SeasonalDecor: React.FC = () => {
  const flakes = useMemo(
    () =>
      Array.from({ length: 16 }, (_, i) => ({
        id: i,
        left: (i * 37 + 11) % 100,
        size: 2 + (i % 3),
        delay: -((i * 2.3) % 18),
        duration: 16 + ((i * 3) % 11),
        drift: (i % 2 ? 1 : -1) * (20 + (i % 4) * 9),
        opacity: 0.22 + (i % 4) * 0.07,
      })),
    []
  );

  return (
    <>
      <div className="site-snow pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden="true">
        {flakes.map((f) => (
          <i
            key={f.id}
            style={{
              left: `${f.left}%`,
              width: f.size,
              height: f.size,
              animationDelay: `${f.delay}s`,
              animationDuration: `${f.duration}s`,
              opacity: f.opacity,
              ['--drift' as any]: `${f.drift}px`,
            }}
          />
        ))}
      </div>
    </>
  );
};

export default SeasonalDecor;
