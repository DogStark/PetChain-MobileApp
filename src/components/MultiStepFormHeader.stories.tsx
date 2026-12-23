import type { Meta, StoryObj } from '@storybook/react';
import React from 'react';
import { View } from 'react-native';

import MultiStepFormHeader from './MultiStepFormHeader';

const meta: Meta<typeof MultiStepFormHeader> = {
  title: 'Components/MultiStepFormHeader',
  component: MultiStepFormHeader,
  decorators: [
    (Story) => (
      <View style={{ flex: 1, backgroundColor: '#ffffff', padding: 24 }}>
        <Story />
      </View>
    ),
  ],
  parameters: {
    notes:
      'Step heading and progress bar for multi-step forms. The RTL variant uses Arabic copy; ' +
      'true mirroring (progress order, reading order) only applies on device after ' +
      'I18nManager.forceRTL and an app reload.',
  },
};

export default meta;

type Story = StoryObj<typeof MultiStepFormHeader>;

const stepHeadingRef = React.createRef<View>();

export const LTR: Story = {
  args: {
    stepHeadingRef,
    announcement: 'Step 2 of 4: Medical history',
    currentStep: 1,
    totalSteps: 4,
    stepStatuses: ['completed', 'pending', 'pending', 'pending'],
  },
};

export const RTL: Story = {
  args: {
    stepHeadingRef,
    announcement: 'الخطوة 2 من 4: التاريخ الطبي',
    currentStep: 1,
    totalSteps: 4,
    stepStatuses: ['completed', 'pending', 'pending', 'pending'],
  },
  parameters: {
    notes: 'Arabic copy for the RTL layout check. Direction is set app-wide via I18nManager.',
  },
};
