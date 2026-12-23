import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';

import LoadingState from './LoadingState';

/**
 * `LoadingState` — Loading indicator with an optional message. The pulsing
 * animation is replaced by a static indicator when Reduce Motion is enabled.
 *
 * ### Props
 * | Prop | Type | Default | Description |
 * |------|------|---------|-------------|
 * | `message` | `string` | `"Loading…"` | Text shown under the indicator |
 * | `size` | `'small' \| 'large'` | `'large'` | Indicator size |
 * | `testID` | `string` | — | Test identifier for the container |
 *
 * ### Usage
 * ```tsx
 * {isLoading ? <LoadingState message="Loading pet profile…" /> : <PetProfile />}
 * ```
 */
const meta: Meta<typeof LoadingState> = {
  title: 'Components/LoadingState',
  component: LoadingState,
  decorators: [
    (Story) => (
      <View style={{ flex: 1, backgroundColor: '#fff' }}>
        <Story />
      </View>
    ),
  ],
  argTypes: {
    message: { control: 'text' },
    size: { control: 'inline-radio', options: ['small', 'large'] },
  },
};

export default meta;

type Story = StoryObj<typeof LoadingState>;

/** Default full-size loading state with the standard message. */
export const Default: Story = {
  args: {
    size: 'large',
  },
};

/** Compact indicator for inline loading (e.g. inside a card or button row). */
export const Small: Story = {
  args: {
    size: 'small',
    message: 'Syncing…',
  },
};

/** Loading state with a descriptive message for a specific operation. */
export const WithCustomMessage: Story = {
  args: {
    size: 'large',
    message: 'Loading health records…',
  },
};

/** Loading state without a message, showing only the indicator. */
export const NoMessage: Story = {
  args: {
    size: 'large',
    message: '',
  },
};
