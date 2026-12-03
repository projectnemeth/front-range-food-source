// Front Range Food Source mark: a sprout above a food box. Also drawn inline in
// src/lib/pickup/staff-ui.html, which cannot import components.
export default function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#22634e" />
      <path
        d="M20 27V17m0 0c0-4 3-7 7-7 0 4-3 7-7 7Zm0 3c0-3.5-2.6-6-6-6 0 3.5 2.6 6 6 6Z"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11 27h18l-2 5H13z"
        fill="#e5edba"
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}
