// One stroke-based icon set, drawn on a 24px grid, coloured by currentColor.
const PATHS = {
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3 7 7M17 17l1.7 1.7M5.3 18.7 7 17M17 7l1.7-1.7" /></>,
  moon: <path d="M20 14.2A8 8 0 0 1 9.8 4a8 8 0 1 0 10.2 10.2Z" />,
  chevron: <path d="m6 9.5 6 6 6-6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  external: <path d="M9 5H5v14h14v-4M13 5h6v6M19 5l-9 9" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,

  candles: <><path d="M8 3v4M8 16v5M16 3v3M16 13v5" /><rect x="5.5" y="7" width="5" height="9" /><rect x="13.5" y="6" width="5" height="7" fill="currentColor" /></>,
  hollow: <><path d="M8 3v4M8 16v5M16 3v3M16 13v5" /><rect x="5.5" y="7" width="5" height="9" /><rect x="13.5" y="6" width="5" height="7" /></>,
  bars: <path d="M8 4v16M4.5 8H8M8 16h3.5M16.5 3v14M13 6.5h3.5M16.5 13H20" />,
  line: <path d="m3 17 5.5-7 4.5 4L21 5" />,
  area: <><path d="m3 14 5.5-6 4.5 4L21 4" /><path d="M3 14v6h18V4l-8 8-4.5-4Z" fill="currentColor" stroke="none" opacity=".25" /></>,
  indicators: <path d="M3 18c3.5 0 4.5-12 8-12 2.5 0 3 5 5 5 1.8 0 2.6-2 5-2M3 11h4M15 18h6" />,
  camera: <><path d="M3.5 8h4L9 5.5h6L16.5 8h4v11h-17Z" /><circle cx="12" cy="13" r="3.5" /></>,
  fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  shrink: <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />,

  cross: <path d="M12 3v7M12 14v7M3 12h7M14 12h7" />,
  trend: <><path d="M6.4 17.6 17.6 6.4" /><circle cx="5" cy="19" r="2" /><circle cx="19" cy="5" r="2" /></>,
  hline: <><path d="M3 12h7M14 12h7" /><circle cx="12" cy="12" r="2" /></>,
  measure: <path d="m3.5 15.5 12-12 5 5-12 12ZM7 12l2 2M10 9l2 2M13 6l2 2" />,
  magnet: <path d="M5 4h4v8a3 3 0 0 0 6 0V4h4v8a7 7 0 0 1-14 0ZM5 8h4M15 8h4" />,
  zoomIn: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5M11 8.2v5.6M8.2 11h5.6" /></>,
  zoomOut: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5M8.2 11h5.6" /></>,
  reset: <path d="M4.5 9.5A8 8 0 1 1 4 13M4 4.5v5h5" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>,
  eyeOff: <path d="M9.5 6A9 9 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-3 3.7M6 7.7A17 17 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.2-1.1M4 4l16 16" />,
  trash: <path d="M4 6.5h16M9 6.5V4h6v2.5M6 6.5 7 20h10l1-13.5M10 10.5v5.5M14 10.5v5.5" />,

  ticket: <path d="M7 20V5M3.5 8.5 7 5l3.5 3.5M17 4v15M13.5 15.5 17 19l3.5-3.5" />,
  list: <path d="M8.5 6H21M8.5 12H21M8.5 18H21M4 6h.01M4 12h.01M4 18h.01" />,
  book: <path d="M3 5h11M3 9h7M3 15h9M3 19h15" />,
  shield: <><path d="M12 3 4.5 6v5.5c0 4.5 3 7.8 7.5 9.5 4.5-1.7 7.5-5 7.5-9.5V6Z" /><path d="m8.7 12 2.3 2.3 4.3-4.6" /></>,
  overview: <path d="M4 4h7v7H4ZM13 4h7v4h-7ZM13 10.5h7V20h-7ZM4 13.5h7V20H4Z" />,
  alert: <path d="M12 4 2.5 20h19ZM12 10v4.5M12 17.2v.1" />,
};

export default function Icon({ name, size = 20, className = "" }) {
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
