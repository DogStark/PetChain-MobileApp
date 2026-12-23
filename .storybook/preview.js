import React from 'react';
import { ThemeProvider } from '../src/context/ThemeContext';
import { lightTheme, darkTheme } from '../src/theme/tokens';

export const parameters = {
  controls: {
    matchers: {
      color: /(background|color)$/i,
      date: /Date$/,
    },
  },
};

export const globalTypes = {
  theme: {
    name: 'Theme',
    description: 'Global theme for components',
    defaultValue: 'light',
    toolbar: {
      icon: 'circlehollow',
      items: [
        { value: 'light', title: 'Light' },
        { value: 'dark', title: 'Dark' },
      ],
      showName: true,
      dynamicTitle: true,
    },
  },
};

export const decorators = [
  (Story, context) => {
    const theme = context.globals.theme === 'dark' ? darkTheme : lightTheme;
    return (
      <ThemeProvider forcedTheme={theme}>
        <div style={{ background: theme.colors.background, color: theme.colors.textPrimary, padding: 16 }}>
          <Story />
        </div>
      </ThemeProvider>
    );
  },
];
