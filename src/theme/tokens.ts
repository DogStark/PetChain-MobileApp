export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 40,
} as const;

export const typography = {
  fontSizes: {
    xs: 12,
    sm: 14,
    md: 16,
    lg: 18,
    xl: 20,
    xxl: 24,
  },
  fontWeights: {
    regular: '400',
    medium: '500',
    semibold: '600',
    bold: '700',
  },
} as const;

export const radii = {
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999,
} as const;

export type ThemeMode = 'light' | 'dark' | 'dark-oled';

export type ThemePreference = 'system' | ThemeMode;

export interface ColorTokens {
  background: string;
  surface: string;
  card: string;
  cardElevated: string;
  input: string;
  subtle: string;
  muted: string;
  overlay: string;
  shadow: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;
  border: string;
  borderStrong: string;
  primary: string;
  primaryText: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
}

export const lightColors: ColorTokens = {
  background: '#FFFFFF',
  surface: '#F7F8FA',
  card: '#FFFFFF',
  cardElevated: '#FFFFFF',
  input: '#F2F3F5',
  subtle: '#F7F8FA',
  muted: '#E9EBEF',
  overlay: 'rgba(0,0,0,0.45)',
  shadow: '#000000',
  textPrimary: '#111827',
  textSecondary: '#4B5563',
  textMuted: '#9CA3AF',
  textInverse: '#FFFFFF',
  border: '#E5E7EB',
  borderStrong: '#D1D5DB',
  primary: '#2563EB',
  primaryText: '#FFFFFF',
  success: '#16A34A',
  warning: '#D97706',
  danger: '#DC2626',
  info: '#0284C7',
};

export const darkColors: ColorTokens = {
  background: '#0F1115',
  surface: '#161A20',
  card: '#1C2128',
  cardElevated: '#242A33',
  input: '#1C2128',
  subtle: '#161A20',
  muted: '#2A313B',
  overlay: 'rgba(0,0,0,0.7)',
  shadow: '#000000',
  textPrimary: '#F3F4F6',
  textSecondary: '#B6BDC8',
  textMuted: '#7C8594',
  textInverse: '#0F1115',
  border: '#2A313B',
  borderStrong: '#3A424E',
  primary: '#60A5FA',
  primaryText: '#0F1115',
  success: '#4ADE80',
  warning: '#FBBF24',
  danger: '#F87171',
  info: '#38BDF8',
};

/**
 * OLED background overrides: pure black (#000000) surfaces for the
 * `dark-oled` theme variant, which saves power on OLED displays.
 */
export const oledBackgroundTokens = {
  background: '#000000',
  surface: '#000000',
  card: '#0A0A0A',
  cardElevated: '#141414',
  input: '#0A0A0A',
  subtle: '#000000',
  muted: '#1A1A1A',
  overlay: 'rgba(0,0,0,0.85)',
  shadow: '#000000',
} as const;

export const darkOledColors: ColorTokens = {
  ...darkColors,
  ...oledBackgroundTokens,
};

export const colorSchemes: Record<ThemeMode, ColorTokens> = {
  light: lightColors,
  dark: darkColors,
  'dark-oled': darkOledColors,
};

export function resolveThemeMode(
  preference: ThemePreference,
  systemScheme: 'light' | 'dark' | null | undefined,
): ThemeMode {
  if (preference === 'system') {
    return systemScheme === 'dark' ? 'dark' : 'light';
  }
  return preference;
}

export const tokens = {
  spacing,
  typography,
  radii,
  colors: colorSchemes,
};
