import { Link } from 'react-router-dom';
import teslaLogo from '../static/tesla-logo.png';
// Assuming image_0.png is in the same directory

interface TeslaPartsCenterLogoProps {
  /** `light` - для темних фонів (футер): білий напис + контрастний підпис. */
  variant?: 'default' | 'light';
};

const TeslaPartsCenterLogo = ({ variant = 'default' }: TeslaPartsCenterLogoProps) => {
  const light = variant === 'light';
  return (
    <Link to="/" className="cursor-pointer flex items-center gap-2 sm:gap-2.5 flex-shrink-0 group min-h-11">
      <span className="relative inline-flex h-7 w-7 sm:h-8 sm:w-8 flex-shrink-0">
        <img
          src={teslaLogo}
          // alt = назва бренду: Google бере його як один із сигналів «site name»
          // (і це коректніше для скрін-рідерів, ніж «Tesla Logo»)
          alt="TeslaPartsCenter"
          width={256}
          height={256}
          className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-105"
        />
        {/* Святкова шапка на логотипі: SVG, без емодзі. Підкладка тією самою червоною, що й знак, щоб шапка читалася на білому. */}
        <svg
          viewBox="0 0 32 20"
          className="pointer-events-none absolute -top-[13px] left-1/2 h-[14px] w-[25px] -translate-x-1/2 rotate-[6deg] sm:h-[15px] sm:w-[27px] sm:-top-[14px]"
          aria-hidden="true"
        >
          <circle cx="14" cy="3.2" r="3.1" fill="#ffffff" />
          <path d="M3.8 19.4 C1.2 14.1 3.4 7.2 8.7 3.1 C11.6 0.8 15.4 0.2 18.7 1 C24.8 2.4 29.4 7.7 30.2 13.8 C30.7 17.6 29.4 20.1 27.4 21.3 C22.7 18 10.1 17.6 3.8 19.4 Z" fill="#b3122b" stroke="#8d0e22" strokeWidth="0.6" />
          <path d="M2.8 21.2 C9.8 17.4 22.9 17.4 30.4 20.1 C32.3 21 31.8 23.4 29.7 23.6 C22.4 24.3 10 24.3 3 23.4 C1.2 23.2 1 22 2.8 21.2 Z" fill="#ffffff" />
          <path d="M8 7.4 L9.9 5.2 M13.3 5 L14.6 2.7 M19 5.8 L20.6 3.8 M23.8 9.4 L25.8 8.1" stroke="#ffffff" strokeWidth="1.3" strokeLinecap="round" opacity="0.92" />
        </svg>
      </span>
      <div className="flex flex-col select-none justify-center">
        <span
          className={`font-montserrat font-black text-sm sm:text-base tracking-wider leading-none group-hover:text-tesla-red transition-colors ${
            light ? 'text-white' : 'text-tesla-dark'
          }`}
        >
          TESLA
        </span>
        <span
          className={`font-montserrat font-semibold text-xs leading-none mt-0.5 ${
            light ? 'text-gray-400' : 'text-gray-500'
          }`}
        >
          Parts Center
        </span>
      </div>
    </Link>
  );
};

export default TeslaPartsCenterLogo;
