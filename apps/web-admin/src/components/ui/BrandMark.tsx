type BrandMarkSize = 'sm' | 'md' | 'lg'

const SIZE_CLASSES: Record<BrandMarkSize, { box: string; svg: string }> = {
  sm: { box: 'size-8 rounded-lg', svg: 'size-[18px]' },
  md: { box: 'size-9 rounded-lg', svg: 'size-[21px]' },
  lg: { box: 'size-10 rounded-[10px]', svg: 'size-[23px]' },
}

/** Architectural isometric warehouse-bay emblem shared across sidebar, login, and favicon. */
export function BrandMark({ size = 'md' }: { size?: BrandMarkSize }) {
  const dims = SIZE_CLASSES[size]
  return (
    <span
      className={`grid shrink-0 place-items-center border border-[#2d5a45] bg-[#012d1d] shadow-[inset_0_1px_0_rgb(207_251_226/12%)] ${dims.box}`}
      aria-hidden="true"
    >
      <svg className={dims.svg} viewBox="0 0 24 24" fill="none">
        {/* Outer isometric cube */}
        <path
          d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5L12 2.5Z"
          stroke="#CFFBE2"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {/* Active bay facet (terracotta) */}
        <path
          d="M12 12 20.5 7.25v4.75L12 16.75V12Z"
          fill="#C85235"
        />
        {/* Internal modular bay grid lines */}
        <path
          d="M3.5 7.25 12 12l8.5-4.75M12 12v9.5M7.75 4.88 16.25 9.62M7.75 14.38 12 16.75l4.25-2.37"
          stroke="#CFFBE2"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Subtle vertical left-bay rack divider */}
        <path
          d="M7.75 9.62v9.5"
          stroke="#CFFBE2"
          strokeWidth="1.1"
          strokeOpacity="0.6"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}
