import { action } from '@storybook/addon-actions';
import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';

import { EmptyState } from './EmptyState';

/**
 * `EmptyState` — Centered placeholder shown when a list or screen has no data,
 * with a single call-to-action button.
 *
 * ### Props
 * | Prop | Type | Default | Description |
 * |------|------|---------|-------------|
 * | `icon` | `Ionicons` glyph name | — | Icon shown above the title |
 * | `title` | `string` | — | Headline |
 * | `description` | `string` | — | Supporting copy |
 * | `buttonText` | `string` | — | Label of the call-to-action |
 * | `onPress` | `() => void` | — | Called when the call-to-action is pressed |
 *
 * ### Usage
 * ```tsx
 * <EmptyState
 *   icon="paw-outline"
 *   title="No pets yet"
 *   description="Add your first pet to start tracking health records."
 *   buttonText="Add pet"
 *   onPress={() => navigation.navigate('AddPet')}
 * />
 * ```
 */
const meta: Meta<typeof EmptyState> = {
  title: 'Components/EmptyState',
  component: EmptyState,
  decorators: [
    (Story) => (
      <View style={{ flex: 1, backgroundColor: '#fff' }}>
        <Story />
      </View>
    ),
  ],
  argTypes: {
    icon: { control: 'text' },
    title: { control: 'text' },
    description: { control: 'text' },
    buttonText: { control: 'text' },
  },
};

export default meta;

type Story = StoryObj<typeof EmptyState>;

/** Default empty state for a list with no pets. */
export const Default: Story = {
  args: {
    icon: 'paw-outline',
    title: 'No pets yet',
    description: 'Add your first pet to start tracking health records.',
    buttonText: 'Add pet',
    onPress: action('onPress'),
  },
};

/** Empty state after a search or filter returns nothing. */
export const NoSearchResults: Story = {
  args: {
    icon: 'search-outline',
    title: 'No results',
    description: 'Try a different name or clear your filters.',
    buttonText: 'Clear filters',
    onPress: action('onPress'),
  },
};

/** Empty state for a schedule with no upcoming appointments. */
export const NoAppointments: Story = {
  args: {
    icon: 'calendar-outline',
    title: 'Nothing scheduled',
    description: 'Book a visit with your vet to see upcoming appointments here.',
    buttonText: 'Book appointment',
    onPress: action('onPress'),
  },
};
