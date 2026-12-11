// Colors and type, matching the original web app (static/style.css), with light and dark themes.
import { useColorScheme } from 'react-native';

export const light = {
  bg: '#f6f4ef',
  bgGlow: '#ece8ff',
  card: '#ffffff',
  text: '#1c1b22',
  muted: '#6d6b78',
  placeholder: '#9a98a3',
  line: '#e7e4dd',
  lineStrong: '#d3cfc6',
  accent: '#5b4fe0',
  accentText: '#ffffff',
  accentSoft: '#eeecfd',
  good: '#1f9d63',
  goodCell: '#34c47c',
  goodSoft: '#e3f6ec',
  goodText: '#ffffff',
  warnSoft: '#fff4dc',
  cell: '#f7f6f2',
  cellPast: '#ebe9e3',
  danger: '#d0453a',
  dangerSoft: '#fbe9e7',
  avL: 86,
  avText: '#2a2833',
  shadow: 'rgba(28, 27, 34, 0.08)',
  toastBg: '#1c1b22',
  toastText: '#ffffff',
};

export type Theme = typeof light;

export const dark: Theme = {
  bg: '#121117',
  bgGlow: '#221d44',
  card: '#1b1a22',
  text: '#efeef5',
  muted: '#a19fae',
  placeholder: '#77758a',
  line: '#2b2935',
  lineStrong: '#3b3947',
  accent: '#8b80ff',
  accentText: '#120f2a',
  accentSoft: '#272347',
  good: '#4fd394',
  goodCell: '#3fcf86',
  goodSoft: '#15301f',
  goodText: '#0b2416',
  warnSoft: '#362c14',
  cell: '#23222c',
  cellPast: '#1a1920',
  danger: '#ff7b6e',
  dangerSoft: '#3a1d1b',
  avL: 32,
  avText: '#f3f2f8',
  shadow: 'rgba(0, 0, 0, 0.35)',
  toastBg: '#efeef5',
  toastText: '#121117',
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

export const font = {
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semibold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
  extrabold: 'PlusJakartaSans_800ExtraBold',
};

/** Mix two #rrggbb colors: amount 0 → a, 1 → b. */
export function mix(a: string, b: string, amount: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  const c = x.map((v, i) => Math.round(v + (y[i] - v) * amount));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Stable pastel color per name (avatars). */
export function avatarColor(name: string, t: Theme) {
  let h = 7;
  for (const ch of name.toLocaleLowerCase()) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${h}, 70%, ${t.avL}%)`;
}
