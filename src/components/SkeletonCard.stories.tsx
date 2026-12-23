import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';

import { SkeletonCard } from './SkeletonCard';

/**
 * `SkeletonCard` — Shimmer placeholder shown while card content loads.
 * The shimmer holds still when Reduce Motion is enabled.
 *
 * ### Props
 * | Prop | Type | Default | Description |
 * |------|------|---------|-------------|
 * | `height` | `number` | `90` | Card height in dp |
 * | `isFullWidth` | `boolean` | `true` | Full-width card with padding |
 * | `lines` | `number` | `3` | Number of text-line placeholders |
 * | `lineGap` | `number` | `8` | Gap between lines in dp |
 * | `style` | `ViewStyle` | — | Style overrides |
 *
 * ### Usage
 * ```tsx
 * {isLoading ? <SkeletonCard lines={2} /> : <PetCardList pets={pets} />}
 * ```
 */
const meta: Meta<typeof SkeletonCard> = {
  title: 'Components/SkeletonCard',
  component: SkeletonCard,
  decorators: [
    (Story) => (
      <View style={{ padding: 16, backgroundColor: '#f5f5f5' }}>
        <Story />
      </View>
    ),
  ],
  argTypes: {
    height: { control: { type: 'range', min: 48, max: 200, step: 4 } },
    lines: { control: { type: 'range', min: 1, max: 6, step: 1 } },
    lineGap: { control: { type: 'range', min: 0, max: 24, step: 2 } },
  },
};

export default meta;

type Story = StoryObj<typeof SkeletonCard>;

/** Default placeholder matching the standard card size. */
export const Default: Story = {
  args: {
    height: 90,
    isFullWidth: true,
    lines: 3,
    lineGap: 8,
  },
};

/** Shorter placeholder for compact list rows. */
export const Compact: Story = {
  args: {
    height: 56,
    isFullWidth: true,
    lines: 1,
  },
};

/** Taller placeholder with more lines, e.g. for a medical record card. */
export const Tall: Story = {
  args: {
    height: 160,
    isFullWidth: true,
    lines: 5,
  },
};
