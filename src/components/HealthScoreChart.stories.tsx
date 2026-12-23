import { action } from '@storybook/addon-actions';
import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';

import HealthScoreChart, { type HealthScoreDataPoint, type MedicalEvent } from './HealthScoreChart';

/**
 * `HealthScoreChart` — Line chart of a pet's health score over time, with a
 * 30D / 90D / 1Y range filter, optional medical event markers and an export action.
 *
 * ### Props
 * | Prop | Type | Default | Description |
 * |------|------|---------|-------------|
 * | `data` | `HealthScoreDataPoint[]` | — | Scored data points (`date`, `score`) |
 * | `medicalEvents` | `MedicalEvent[]` | — | Vaccinations, treatments and diagnoses marked on the chart |
 * | `onExport` | `() => void` | — | Shows the Export button when provided |
 * | `height` | `number` | — | Chart height in dp |
 *
 * ### Usage
 * ```tsx
 * <HealthScoreChart data={scores} medicalEvents={events} onExport={exportCsv} />
 * ```
 */
const meta: Meta<typeof HealthScoreChart> = {
  title: 'Components/HealthScoreChart',
  component: HealthScoreChart,
  decorators: [
    (Story) => (
      <View style={{ padding: 16, backgroundColor: '#fff' }}>
        <Story />
      </View>
    ),
  ],
  argTypes: {
    height: { control: { type: 'range', min: 160, max: 400, step: 8 } },
  },
};

export default meta;

type Story = StoryObj<typeof HealthScoreChart>;

/** Returns an ISO date string `days` days before today. */
const daysAgo = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
};

const scores: HealthScoreDataPoint[] = [
  { date: daysAgo(84), score: 72 },
  { date: daysAgo(70), score: 75 },
  { date: daysAgo(56), score: 74 },
  { date: daysAgo(42), score: 78 },
  { date: daysAgo(28), score: 80 },
  { date: daysAgo(14), score: 77 },
  { date: daysAgo(1), score: 82 },
];

const events: MedicalEvent[] = [
  { date: daysAgo(56), type: 'vaccination', label: 'Rabies booster' },
  { date: daysAgo(28), type: 'treatment', label: 'Ear infection' },
];

/** Typical score history with no medical events. */
export const Default: Story = {
  args: {
    data: scores,
    height: 240,
  },
};

/** Score history with vaccination and treatment markers. */
export const WithMedicalEvents: Story = {
  args: {
    data: scores,
    medicalEvents: events,
    height: 240,
    onExport: action('onExport'),
  },
};

/** Single data point, e.g. a pet with only one recorded assessment. */
export const SinglePoint: Story = {
  args: {
    data: [{ date: daysAgo(1), score: 81 }],
    height: 240,
  },
};

/** Empty state when no scores have been recorded in the selected range. */
export const Empty: Story = {
  args: {
    data: [],
    height: 240,
  },
};
