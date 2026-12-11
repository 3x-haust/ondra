import { useTheme } from "styled-components";

import { usePrefs, type Lang } from "@axolotl/kit";

export const GITHUB = "https://github.com/3x-haust/ondra";
export const RELEASES = `${GITHUB}/releases/latest`;

export function useLang(): Lang {
  return usePrefs((s) => s.lang);
}

export function useL() {
  const lang = useLang();
  return <T,>(ko: T, en: T) => (lang === "ko" ? ko : en);
}

export function useScheme() {
  return useTheme().scheme;
}

const ring = "M44.50,27.62 A16.5,16.5 0 1 1 36.95,19.23";

export function Mark({ className = "mark", dot }: { className?: string; dot?: string }) {
  return (
    <svg className={className} viewBox="6 4 52 56" aria-hidden="true">
      <path d={ring} fill="none" stroke="currentColor" strokeWidth="11" />
      <circle cx="50.38" cy="14.73" r="6.5" fill={dot ?? "var(--accent)"} />
    </svg>
  );
}

const letters = [
  ["0", "M596 -22C914 -22 1116 202 1116 538C1116 876 914 1100 596 1100C280 1100 76 876 76 538C76 202 280 -22 596 -22ZM598 182C420 182 334 340 334 540C334 738 420 898 598 898C772 898 858 738 858 540C858 340 772 182 598 182Z"],
  ["1120", "M378 636C378 794 472 884 608 884C742 884 820 798 820 652V0H1074V692C1076 952 928 1100 702 1100C540 1100 430 1024 380 902H366V1086H122V0H378Z"],
  ["2245", "M526 -20C714 -20 798 92 838 172H852V0H1102V1448H848V908H838C800 986 720 1100 528 1100C276 1100 78 904 78 542C78 184 270 -20 526 -20ZM596 190C428 190 338 338 338 544C338 746 426 892 596 892C762 892 854 754 854 544C854 332 760 190 596 190Z"],
  ["3411", "M122 0H378V640C378 778 482 876 624 876C666 876 720 868 742 860V1096C718 1100 678 1102 650 1102C526 1102 420 1030 382 906H370V1086H122Z"],
  ["4111", "M72 306C72 92 228 -22 436 -22C606 -22 708 58 756 150H764V0H1008V726C1008 1016 770 1100 564 1100C292 1100 126 960 108 776H354C374 854 444 906 558 906C684 906 754 844 754 736V650C707 648 551 639 476 634C274 622 72 550 72 306ZM318 308C318 404 394 454 516 464L756 480V390C756 268 656 166 502 166C394 166 318 214 318 308Z"],
] as const;

export function Wordmark({ className = "wordmark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 6560 1470" role="img" aria-label="Ondra">
      <g transform="translate(0 300) scale(21) translate(-6 -4)">
        <path d={ring} fill="none" stroke="currentColor" strokeWidth="11" />
        <circle cx="50.38" cy="14.73" r="6.5" fill="var(--accent)" />
      </g>
      <g transform="translate(1320 1448) scale(1 -1)" fill="currentColor">
        {letters.map(([x, d]) => (
          <path key={x} transform={`translate(${x} 0)`} d={d} />
        ))}
      </g>
    </svg>
  );
}

export function AppIcon({ className = "" }: { className?: string }) {
  return (
    <span className={`appicon ${className}`.trim()}>
      <Mark dot="#4d9cf0" />
    </span>
  );
}

export function Ico({ d, className = "ico" }: { d: string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: d }} />
  );
}

export const glyph = {
  chat: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4 3.5V16h0A2 2 0 0 1 4 14z"/>',
  folder: '<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l1.8 2h7.6a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  check: '<path d="m5 12.5 4.2 4L19 7"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5z"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  cursor: '<path d="M5 3.5 18.5 10l-6 1.6-2.6 5.9z"/>',
  memory: '<path d="M7 4.5h10a1.5 1.5 0 0 1 1.5 1.5v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5z"/>',
  repeat: '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19m0 0-3-3m3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5m0 0 3 3m-3-3 3-3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  merge: '<circle cx="7" cy="5.5" r="2"/><circle cx="7" cy="18.5" r="2"/><circle cx="17" cy="12" r="2"/><path d="M7 7.5v9M7 9c0 2.5 2 3 4 3h4"/>',
  shapes: '<rect x="4" y="13" width="7" height="7" rx="1.5"/><circle cx="16.5" cy="7.5" r="3.5"/><path d="m13.5 20 3-5.5 3 5.5z"/>',
  bolt: '<path d="M13 3 5 13.5h6L10.5 21 19 10.5h-6z"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 18.5h19"/>',
  desktop: '<rect x="3.5" y="4" width="17" height="11.5" rx="1.5"/><path d="M9.5 20h5M12 15.5V20"/>',
  down: '<path d="M12 4v12m0 0-5-5m5 5 5-5M5 20h14"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  wave: '<path d="M3 12h2l2-5 3 10 3-12 3 10 2-3h3"/>',
  pet: '<path d="M7 9.5c-1.5 0-2.5-1.4-2.5-3S5.5 3.5 7 3.5 9.5 5 9.5 6.5 8.5 9.5 7 9.5zM17 9.5c1.5 0 2.5-1.4 2.5-3s-1-3-2.5-3-2.5 1.5-2.5 3 1 3 2.5 3zM12 20.5c-3.5 0-6-2-6-4.5S8.5 11 12 11s6 2.5 6 5-2.5 4.5-6 4.5z"/>',
  btw: '<path d="M5 6.5A1.5 1.5 0 0 1 6.5 5h8A1.5 1.5 0 0 1 16 6.5v5a1.5 1.5 0 0 1-1.5 1.5H10l-3 2.5V13h-.5A1.5 1.5 0 0 1 5 11.5z"/><path d="M18 9.5h.5A1.5 1.5 0 0 1 20 11v5a1.5 1.5 0 0 1-1.5 1.5H18V20l-3-2.5h-3"/>',
};

export type GlyphName = keyof typeof glyph;

export function Icon({ name, className = "ico" }: { name: GlyphName; className?: string }) {
  return <Ico d={glyph[name]} className={className} />;
}

export function Apple({ className = "logo" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M16.37 12.73c-.02-2.13 1.74-3.16 1.82-3.21-1-1.45-2.54-1.65-3.08-1.67-1.31-.13-2.56.77-3.23.77-.67 0-1.69-.75-2.78-.73-1.43.02-2.75.83-3.49 2.11-1.49 2.58-.38 6.4 1.07 8.5.71 1.03 1.55 2.18 2.66 2.14 1.07-.04 1.47-.69 2.76-.69 1.29 0 1.65.69 2.78.67 1.15-.02 1.88-1.05 2.58-2.08.81-1.19 1.15-2.35 1.17-2.41-.03-.01-2.24-.86-2.26-3.4zM14.25 6.47c.59-.71.99-1.7.88-2.69-.85.03-1.88.57-2.49 1.28-.55.63-1.03 1.64-.9 2.61.95.07 1.92-.48 2.51-1.2z" />
    </svg>
  );
}

export function Windows({ className = "logo" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 5.5 10.4 4.5v7H3zM11.4 4.35 21 3v8.5h-9.6zM3 12.5h7.4v7L3 18.5zM11.4 12.5H21V21l-9.6-1.35z" />
    </svg>
  );
}

export function Linux({ className = "logo" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.5c-2.2 0-3.4 1.8-3.4 4.3 0 1.4.4 2.4-.6 3.9-1.2 1.8-3 4.2-2.6 6.4.2 1 .9 1.3 1.4 1.1-.4.9-1.6 1.2-1.6 2.1 0 .8 1.4 1 2.8 1.1 1.2.1 1.9-.6 2.4-.9.6-.1 1.7-.1 2.6 0 .5.3 1.2 1 2.4.9 1.4-.1 2.8-.3 2.8-1.1 0-.9-1.2-1.2-1.6-2.1.5.2 1.2-.1 1.4-1.1.4-2.2-1.4-4.6-2.6-6.4-1-1.5-.6-2.5-.6-3.9 0-2.5-1.2-4.3-3.4-4.3zm-1.3 3.4c.4 0 .7.5.7 1.1s-.3 1.1-.7 1.1-.7-.5-.7-1.1.3-1.1.7-1.1zm2.6 0c.4 0 .7.5.7 1.1s-.3 1.1-.7 1.1-.7-.5-.7-1.1.3-1.1.7-1.1zM12 8.6c.8 0 1.9.6 1.9 1 0 .3-1.2 1-1.9 1s-1.9-.7-1.9-1c0-.4 1.1-1 1.9-1z" />
    </svg>
  );
}

export function GitHubLogo({ className = "logo" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.5a9.5 9.5 0 0 0-3 18.52c.47.09.65-.2.65-.46v-1.6c-2.64.57-3.2-1.27-3.2-1.27-.43-1.1-1.06-1.39-1.06-1.39-.86-.59.07-.58.07-.58.95.07 1.46.98 1.46.98.85 1.45 2.22 1.03 2.76.79.09-.62.33-1.03.6-1.27-2.11-.24-4.33-1.05-4.33-4.7 0-1.04.37-1.89.98-2.55-.1-.24-.43-1.2.09-2.51 0 0 .8-.26 2.61.97a9 9 0 0 1 4.75 0c1.81-1.23 2.61-.97 2.61-.97.52 1.31.19 2.27.09 2.51.61.66.98 1.51.98 2.55 0 3.66-2.23 4.46-4.35 4.7.34.29.65.87.65 1.76v2.6c0 .26.17.56.66.46A9.5 9.5 0 0 0 12 2.5z" />
    </svg>
  );
}
