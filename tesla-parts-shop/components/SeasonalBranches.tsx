import React from 'react';

/** Святкові ялинові гілки по кутах хедера: тиха сезонна декорація, без емодзі. */
const SeasonalBranches: React.FC = () => {
  const Branch: React.FC<{ flip?: boolean }> = ({ flip }) => (
    <svg
      viewBox="0 0 210 118"
      className={`pointer-events-none absolute top-0 hidden h-[74px] w-auto select-none md:block ${flip ? 'right-0' : 'left-0'}`}
      style={flip ? { transform: 'scaleX(-1)' } : undefined}
      aria-hidden="true"
    >
      <path d="M0 0 L118 0 C104 14 90 24 74 32 C58 40 44 50 33 64 C22 78 16 92 13 106 C8 92 2 80 -6 70 Z" fill="#143024" />
      <path d="M0 4 L96 4 C84 16 72 25 58 33 C44 41 32 51 22 63 Z" fill="#1B4130" />
      <path d="M0 30 L70 30 C60 40 50 48 39 55 C28 62 18 71 8 82 Z" fill="#1E4835" />
      <path d="M0 60 L46 60 C38 69 30 76 21 82 C13 87 6 93 0 100 Z" fill="#235140" />
      <g fill="#f4f8fc" opacity=".9">
        <path d="M4 6 C34 4 62 8 84 18 C58 16 30 18 8 24 Z" />
        <path d="M2 32 C24 31 46 35 62 42 C42 41 20 44 4 50 Z" />
        <path d="M2 62 C16 62 30 66 41 72 C28 71 13 74 3 79 Z" />
        <circle cx="96" cy="12" r="2.6" />
        <circle cx="70" cy="26" r="2.2" />
        <circle cx="52" cy="46" r="2.2" />
        <circle cx="34" cy="64" r="2" />
        <circle cx="20" cy="86" r="1.8" />
      </g>
      <g>
        <circle cx="44" cy="18" r="6" fill="#b8202f" />
        <circle cx="44" cy="18" r="2.2" fill="#e0554f" opacity=".75" />
        <circle cx="86" cy="34" r="5" fill="#e0b969" />
        <circle cx="86" cy="34" r="1.8" fill="#f6e2a8" opacity=".8" />
        <circle cx="26" cy="52" r="5.5" fill="#b8202f" />
        <circle cx="26" cy="52" r="2" fill="#e0554f" opacity=".7" />
        <circle cx="58" cy="58" r="4.4" fill="#e0b969" />
        <circle cx="12" cy="82" r="4.4" fill="#b8202f" />
      </g>
      <g stroke="#c9d8e6" strokeWidth=".9" opacity=".55">
        <path d="M44 12 V24" />
        <path d="M86 28 V40" />
        <path d="M26 46 V58" />
        <path d="M58 52 V64" />
      </g>
    </svg>
  );

  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-0 overflow-hidden" aria-hidden="true">
      <Branch />
      <Branch flip />
    </div>
  );
};

export default SeasonalBranches;
