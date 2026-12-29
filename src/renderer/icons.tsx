import type { SVGProps } from 'react';

// 24px stroke icons drawn for AgenMobi. Stroke width and caps follow the UI spec (1.75, round).
const paths = {
  pulse: <path d="M2 12h5l3-8 4 16 3-8h5" />,
  broadcast: <><circle cx="12" cy="12" r="2" /><path d="M8 7.5a6 6 0 0 0 0 9m8-9a6 6 0 0 1 0 9M5 4.5a10.4 10.4 0 0 0 0 15m14-15a10.4 10.4 0 0 1 0 15" /></>,
  wall: <><rect x="3" y="3" width="7.5" height="9" rx="1.8" /><rect x="13.5" y="3" width="7.5" height="6" rx="1.8" /><rect x="3" y="15" width="7.5" height="6" rx="1.8" /><rect x="13.5" y="12" width="7.5" height="9" rx="1.8" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M3 14.5h18M10 9v11" /></>,
  groups: <><rect x="2.5" y="6" width="7" height="13" rx="1.8" /><rect x="14.5" y="6" width="7" height="13" rx="1.8" /><path d="M9.5 10.5h5M12.5 8.5l2 2-2 2" /><path d="M14.5 15.5h-5M11.5 13.5l-2 2 2 2" /></>,
  jobs: <><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3 6l1.2 1.2L6.5 5M3 12l1.2 1.2 2.3-2.2" /><circle cx="4.5" cy="18" r="1.4" /></>,
  ai: <><path d="M12 3c.7 3.9 2.1 5.3 6 6-3.9.7-5.3 2.1-6 6-.7-3.9-2.1-5.3-6-6 3.9-.7 5.3-2.1 6-6z" /><path d="M18.5 15.5c.3 1.6.9 2.2 2.5 2.5-1.6.3-2.2.9-2.5 2.5-.3-1.6-.9-2.2-2.5-2.5 1.6-.3 2.2-.9 2.5-2.5z" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  qr: <><rect x="3" y="3" width="7" height="7" rx="1.2" /><rect x="14" y="3" width="7" height="7" rx="1.2" /><rect x="3" y="14" width="7" height="7" rx="1.2" /><path d="M14 14h3v3h-3zM20 14v.01M20 20h-3v-3M14 20v.01" /></>,
  wifi: <><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a14.5 14.5 0 0 1 20 0" /><circle cx="12" cy="19.5" r=".8" fill="currentColor" /></>,
  usb: <><path d="M12 2v15M9 5l3-3 3 3" /><path d="M7 10v2.5l5 3 5-3V9" /><circle cx="12" cy="19.5" r="2" /><rect x="15.5" y="7" width="3" height="2.5" rx=".5" /><circle cx="7" cy="9" r="1.2" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M14.5 8.5l2 2" /></>,
  back: <path d="M16 5.5v13l-10-6.5z" />,
  home: <circle cx="12" cy="12" r="6.5" />,
  recents: <rect x="6" y="6" width="12" height="12" rx="2" />,
  volUp: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M16 12h5M18.5 9.5v5" /></>,
  volDown: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M16 12h5" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-9 9" /></>,
  apk: <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>,
  launch: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10.5 9.5l4 2.5-4 2.5z" /></>,
  camera: <><path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13.5" r="3.5" /></>,
  more: <><circle cx="5.5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="18.5" cy="12" r="1.2" fill="currentColor" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  copy: <><rect x="8.5" y="8.5" width="12" height="12" rx="2" /><path d="M15.5 8.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 13a8 8 0 0 0 14.3 4.6L20 15.5" /><path d="M4 3.5v5h5M20 20.5v-5h-5" /></>,
  chevronLeft: <path d="M15 5l-7 7 7 7" />,
  chevronUp: <path d="M5 15l7-7 7 7" />,
  flow: <><rect x="3.5" y="3" width="8" height="5.5" rx="1.6" /><rect x="12.5" y="15.5" width="8" height="5.5" rx="1.6" /><path d="M7.5 8.5v3.5a2 2 0 0 0 2 2h5a2 2 0 0 1 2 2v-.5" /></>,
  chevronRight: <path d="M9 5l7 7-7 7" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  attach: <path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  link: <><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A1 1 0 0 1 10 3.5h4a1 1 0 0 1 1 1V7" /></>,
  edit: <><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></>,
  phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10.5 18h3" /></>,
  alert: <><path d="M12 3.5l9.5 16.5h-19z" /><path d="M12 10v4.5M12 17.5v.01" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.5v.01" /></>,
  keyboard: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14.5h9" /></>,
  send: <><path d="M21 3L10.5 13.5" /><path d="M21 3l-6.5 18-4-7.5L3 9.5z" /></>,
  hand: <><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V13" /><path d="M17 9.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-1a7 7 0 0 1-5.7-3L3.6 14a1.5 1.5 0 0 1 2.4-1.8L8 14.5" /></>,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
  crown: <path d="M4 18h16M4.5 15L3 7l5 3.5L12 5l4 5.5L21 7l-1.5 8z" />,
  folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.5h8.8A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M12.5 15H17" /></>,
  unplug: <><path d="M7 7l10 10M14 4l-2.5 2.5M20 10l-2.5 2.5M9.5 17.5L7 20M4 14l2.5-2.5" /><path d="M8.5 9.5l-2 2a3.5 3.5 0 0 0 5 5l2-2M15.5 14.5l2-2a3.5 3.5 0 0 0-5-5l-2 2" /></>,
  user: <><circle cx="12" cy="8.5" r="3.8" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>,
  sms: <><path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z" /><path d="M7 9h10M7 12h6" /></>,
  sim: <><path d="M7 2.5h7.5L19 7v13a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 6 20V4a1.5 1.5 0 0 1 1-1.5z" /><rect x="9" y="11" width="6" height="7" rx="1" /><path d="M12 11v7M9 14.5h6" /></>,
  scan: <><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /><path d="M8 12h8" /></>,
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>{paths[name]}</svg>;
}

export function BrandMark({ size = 28 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="100 100 824 824" aria-hidden="true">
    <defs>
      <linearGradient id="bm-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2A2A2F" /><stop offset="1" stopColor="#141416" /></linearGradient>
      <mask id="bm-cut"><rect width="1024" height="1024" fill="#fff" /><circle cx="648" cy="318" r="112" fill="#000" /></mask>
    </defs>
    <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bm-bg)" />
    <g mask="url(#bm-cut)">
      <rect x="352" y="262" width="296" height="528" rx="62" fill="none" stroke="#F4F4F6" strokeWidth="40" />
      <rect x="458" y="712" width="84" height="16" rx="8" fill="#F4F4F6" fillOpacity="0.5" />
    </g>
    <path d="M648 224C661 285 681 305 742 318 681 331 661 351 648 412 635 351 615 331 554 318 615 305 635 285 648 224Z" fill="#7B84FF" />
  </svg>;
}
