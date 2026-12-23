import type { Meta, StoryObj } from '@storybook/react';
import { Text, TouchableOpacity, View } from 'react-native';

import { ToastProvider, useToast, type ToastVariant } from '../context/ToastContext';

/**
 * `Toast` — Transient feedback banner rendered by `ToastProvider` and shown
 * through the `useToast().show(message, { variant })` hook. Stories use a
 * trigger button so each variant can be shown on demand.
 *
 * ### Variants
 * | Variant | Use for |
 * |---------|---------|
 * | `info` | Neutral status (default) |
 * | `success` | Completed actions (saved, copied) |
 * | `error` | Failed actions |
 *
 * ### Usage
 * ```tsx
 * const toast = useToast();
 * toast.show('Record saved', { variant: 'success' });
 * ```
 */
const meta: Meta = {
  title: 'Components/Toast',
};

export default meta;

type Story = StoryObj;

const ToastTrigger = ({ message, variant }: { message: string; variant: ToastVariant }) => {
  const toast = useToast();
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`Show ${variant} toast`}
      onPress={() => toast.show(message, { variant })}
      style={{ backgroundColor: '#4CAF50', padding: 12, borderRadius: 8, alignSelf: 'flex-start' }}
    >
      <Text style={{ color: '#fff', fontWeight: '600' }}>Show {variant} toast</Text>
    </TouchableOpacity>
  );
};

const renderWithProvider = (variant: ToastVariant, message: string) => (
  <ToastProvider>
    <View style={{ padding: 16, minHeight: 120 }}>
      <Text style={{ marginBottom: 12, color: '#333' }}>Tap the button to show the toast.</Text>
      <ToastTrigger message={message} variant={variant} />
    </View>
  </ToastProvider>
);

/** Neutral informational toast. */
export const Info: Story = {
  render: () => renderWithProvider('info', 'Sync will resume when you are back online.'),
};

/** Success toast after a completed action. */
export const Success: Story = {
  render: () => renderWithProvider('success', 'Pet profile saved.'),
};

/** Error toast after a failed action. */
export const ErrorVariant: Story = {
  render: () => renderWithProvider('error', 'Could not save. Please try again.'),
};
