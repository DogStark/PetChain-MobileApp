import { action } from '@storybook/addon-actions';
import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

import AccessibleModal from './AccessibleModal';

/**
 * `AccessibleModal` — Modal dialog with focus management, screen-reader
 * announcement and a backdrop that can optionally dismiss it.
 *
 * ### Props
 * | Prop | Type | Default | Description |
 * |------|------|---------|-------------|
 * | `visible` | `boolean` | — | Controls visibility |
 * | `onClose` | `() => void` | — | Called on close / backdrop dismiss |
 * | `title` | `string` | — | Dialog title, also used for announcements |
 * | `children` | `ReactNode` | — | Dialog body |
 * | `dismissOnBackdropPress` | `boolean` | `true` | Allow tapping the backdrop to close |
 * | `returnFocusRef` | `RefObject<View>` | — | Element to focus when closed |
 * | `announcement` | `string` | `"<title> dialog"` | Screen-reader announcement |
 *
 * ### Usage
 * ```tsx
 * <AccessibleModal visible={open} onClose={() => setOpen(false)} title="Confirm">
 *   <Text>Delete this record?</Text>
 * </AccessibleModal>
 * ```
 */
const meta: Meta<typeof AccessibleModal> = {
  title: 'Components/AccessibleModal',
  component: AccessibleModal,
  argTypes: {
    visible: { control: 'boolean' },
    title: { control: 'text' },
    dismissOnBackdropPress: { control: 'boolean' },
  },
};

export default meta;

type Story = StoryObj<typeof AccessibleModal>;

/** Open dialog with body content and a confirm action. */
export const Default: Story = {
  args: {
    visible: true,
    title: 'Confirm action',
    onClose: action('onClose'),
    children: <Text>Are you sure you want to continue?</Text>,
  },
};

/** Loading state inside the dialog while an action is in progress. */
export const Loading: Story = {
  args: {
    visible: true,
    title: 'Saving',
    onClose: action('onClose'),
    children: <Text>Saving your changes…</Text>,
  },
};

/** Error state inside the dialog when an action fails. */
export const ErrorState: Story = {
  args: {
    visible: true,
    title: 'Could not save',
    onClose: action('onClose'),
    children: (
      <Text accessibilityRole="alert" style={{ color: '#B91C1C' }}>
        Something went wrong. Check your connection and try again.
      </Text>
    ),
  },
};

/** Dialog that cannot be dismissed by tapping the backdrop. */
export const NoBackdropDismiss: Story = {
  args: {
    visible: true,
    title: 'Required step',
    dismissOnBackdropPress: false,
    onClose: action('onClose'),
    children: <Text>You must acknowledge this notice to continue.</Text>,
  },
};

/** Controlled example: the parent owns `visible` and toggles it from a trigger. */
export const Controlled: Story = {
  args: {
    visible: false,
    title: 'Controlled dialog',
    onClose: action('onClose'),
  },
  render: (args) => {
    const [open, setOpen] = useState(false);
    return (
      <View style={{ padding: 16 }}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Open dialog"
          onPress={() => setOpen(true)}
          style={{ backgroundColor: '#4CAF50', padding: 12, borderRadius: 8 }}
        >
          <Text style={{ color: '#fff', fontWeight: '600' }}>Open dialog</Text>
        </TouchableOpacity>
        <AccessibleModal
          {...args}
          visible={open}
          onClose={() => {
            args.onClose?.();
            setOpen(false);
          }}
        >
          <Text>Open state: {String(open)}</Text>
        </AccessibleModal>
      </View>
    );
  },
};
