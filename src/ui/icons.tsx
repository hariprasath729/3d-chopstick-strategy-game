import type { ReactNode } from 'react';

/** Drawn from straight strokes, like everything else on the table. */
const Icon = ({ children, fill }: { children: ReactNode; fill?: boolean }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const PauseIcon = () => (
  <Icon fill>
    <path d="M6 4h4.4l-.9 16H6.9zM13.6 4H18l-.9 16h-2.6z" />
  </Icon>
);
export const RestartIcon = () => (
  <Icon>
    <path d="M19.5 13.5 16 18.6l-6 1.2-4.8-3.7-.9-6 3.5-5 6-1 4.7 3" />
    <path d="M19.4 2.6 18.6 7.4 13.8 6.8" />
  </Icon>
);
export const SoundIcon = ({ on }: { on: boolean }) => (
  <Icon>
    <path d="M3.5 9.5v5h3.6l5.4 4.4V5.1L7.1 9.5z" />
    {on ? <path d="m16 9 1.6 3L16 15M18.8 6.4l2.7 5.6-2.7 5.6" /> : <path d="m16 9.4 5.2 5.2M21.2 9.4 16 14.6" />}
  </Icon>
);
export const HistoryIcon = () => (
  <Icon>
    <path d="M9 6h11.5M9 12h11.5M9 18h7.5M3.5 6h2M3.5 12h2M3.5 18h2" />
  </Icon>
);
export const ChatIcon = () => (
  <Icon>
    <path d="M3.5 4.5h17v11.5h-9L6.5 20.5V16h-3z" />
  </Icon>
);
export const RankIcon = () => (
  <Icon>
    <path d="M3.5 20V12h5.4M8.9 20V5h6.2v15M15.1 9.5h5.4V20M2 20h20" />
  </Icon>
);
export const PersonIcon = () => (
  <Icon>
    <path d="m12 3.5 3.8 2.3v4.4L12 12.6l-3.8-2.4V5.8zM4 20.5l1.8-4.8h12.4l1.8 4.8" />
  </Icon>
);
export const SettingsIcon = () => (
  <Icon>
    <path d="M3 7h8M16.5 7H21M3 17h4.5M13 17h8M11 4h5.5v6H11zM7.5 14H13v6H7.5z" />
  </Icon>
);
export const RulesIcon = () => (
  <Icon>
    <path d="M12 6.5 4 4v14.5l8 2.5 8-2.5V4zM12 6.5V21" />
  </Icon>
);
export const CloseIcon = () => (
  <Icon>
    <path d="m5 5 14 14M19 5 5 19" />
  </Icon>
);
export const BackIcon = () => (
  <Icon>
    <path d="M20.5 12H4.5M11 5l-7 7 7 7" />
  </Icon>
);
export const LockIcon = () => (
  <Icon>
    <path d="M5 11h14v9H5zM8 11V7l2.2-3h3.6L16 7v4" />
  </Icon>
);
export const StarIcon = ({ on }: { on: boolean }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" className="star" data-on={on || undefined} aria-hidden="true">
    <path d="m12 2.8 2.7 6.3 6.8.6-5.2 4.5 1.6 6.7L12 17.3l-5.9 3.6 1.6-6.7-5.2-4.5 6.8-.6z" strokeWidth="1.6" strokeLinejoin="round" />
  </svg>
);
