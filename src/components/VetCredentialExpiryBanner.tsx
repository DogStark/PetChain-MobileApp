import React, { useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { VetCredentialStatus } from '../services/vetService';

interface Props {
  status: VetCredentialStatus;
  /** Vet phone number used by the contact-vet action. */
  vetPhone?: string;
}

/** Dismissible warning when expiring; non-dismissible block notice when expired. */
const VetCredentialExpiryBanner: React.FC<Props> = ({ status, vetPhone }) => {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(false);

  if (status.state === 'expiring') {
    if (dismissed) return null;
    return (
      <View style={[styles.banner, styles.warning]} accessibilityRole="alert">
        <Text style={styles.text}>
          {t('medical.vet_credential_expiring', { days: status.daysRemaining })}
        </Text>
        <TouchableOpacity onPress={() => setDismissed(true)}>
          <Text style={styles.action}>{t('medical.vet_credential_dismiss')}</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (status.state === 'expired') {
    return (
      <View style={[styles.banner, styles.blocked]} accessibilityRole="alert">
        <Text style={styles.text}>
          {t('medical.vet_credential_expired', {
            date: new Date(status.expiresAt).toLocaleDateString(),
          })}
        </Text>
        {vetPhone ? (
          <TouchableOpacity onPress={() => Linking.openURL(`tel:${vetPhone}`)}>
            <Text style={styles.action}>{t('medical.vet_credential_contact')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }
  return null;
};

const styles = StyleSheet.create({
  banner: { padding: 12, borderRadius: 8, marginBottom: 12 },
  warning: { backgroundColor: '#FFF4CE' },
  blocked: { backgroundColor: '#FDE7E9' },
  text: { color: '#333', marginBottom: 6 },
  action: { color: '#0A66C2', fontWeight: '600' },
});

export default VetCredentialExpiryBanner;
