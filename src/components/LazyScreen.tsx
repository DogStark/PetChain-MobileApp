import React, { Suspense, useEffect, useRef } from 'react';
import { View, Animated, StyleSheet, Easing } from 'react-native';

import ErrorBoundary from './ErrorBoundary';

type SkeletonVariant = 'PetList' | 'Appointments' | 'Medications' | 'HealthAlerts';

interface Props {
  children: React.ReactNode;
  /** Screen name forwarded to Sentry context */
  screenName?: string;
  /** Pet ID forwarded to Sentry context (optional) */
  petId?: string;
  /** User ID forwarded to Sentry context (optional) */
  userId?: string;
  /** Skeleton layout to render while the lazy screen loads */
  skeleton?: SkeletonVariant;
}

const usePulse = () => {
  const opacity = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.4,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);

  return opacity;
};

const Placeholder = ({ style, opacity }: { style?: object; opacity: Animated.Value }) => (
  <Animated.View style={[styles.placeholder, style, { opacity }]} />
);

const PetListSkeleton = ({ opacity }: { opacity: Animated.Value }) => (
  <View style={styles.content}>
    {[0, 1, 2, 3].map((i) => (
      <View key={i} style={styles.cardRow}>
        <Placeholder style={styles.avatar} opacity={opacity} />
        <View style={styles.cardText}>
          <Placeholder style={styles.lineWide} opacity={opacity} />
          <Placeholder style={styles.lineNarrow} opacity={opacity} />
        </View>
      </View>
    ))}
  </View>
);

const AppointmentsSkeleton = ({ opacity }: { opacity: Animated.Value }) => (
  <View style={styles.content}>
    {[0, 1, 2].map((i) => (
      <View key={i} style={styles.cardBlock}>
        <Placeholder style={styles.lineWide} opacity={opacity} />
        <Placeholder style={styles.lineMedium} opacity={opacity} />
        <Placeholder style={styles.lineNarrow} opacity={opacity} />
      </View>
    ))}
  </View>
);

const MedicationsSkeleton = ({ opacity }: { opacity: Animated.Value }) => (
  <View style={styles.content}>
    {[0, 1, 2, 3].map((i) => (
      <View key={i} style={styles.cardRow}>
        <Placeholder style={styles.pillIcon} opacity={opacity} />
        <View style={styles.cardText}>
          <Placeholder style={styles.lineMedium} opacity={opacity} />
          <Placeholder style={styles.lineNarrow} opacity={opacity} />
        </View>
      </View>
    ))}
  </View>
);

const HealthAlertsSkeleton = ({ opacity }: { opacity: Animated.Value }) => (
  <View style={styles.content}>
    {[0, 1, 2].map((i) => (
      <View key={i} style={styles.cardBlock}>
        <View style={styles.alertHeader}>
          <Placeholder style={styles.alertDot} opacity={opacity} />
          <Placeholder style={styles.lineMedium} opacity={opacity} />
        </View>
        <Placeholder style={styles.lineWide} opacity={opacity} />
        <Placeholder style={styles.lineNarrow} opacity={opacity} />
      </View>
    ))}
  </View>
);

const Fallback = ({ variant }: { variant: SkeletonVariant }) => {
  const opacity = usePulse();

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Placeholder style={styles.headerTitle} opacity={opacity} />
      </View>
      {variant === 'PetList' && <PetListSkeleton opacity={opacity} />}
      {variant === 'Appointments' && <AppointmentsSkeleton opacity={opacity} />}
      {variant === 'Medications' && <MedicationsSkeleton opacity={opacity} />}
      {variant === 'HealthAlerts' && <HealthAlertsSkeleton opacity={opacity} />}
      <View style={styles.tabBar}>
        {[0, 1, 2, 3].map((i) => (
          <Placeholder key={i} style={styles.tabItem} opacity={opacity} />
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  header: { paddingHorizontal: 16, paddingTop: 48, paddingBottom: 16 },
  headerTitle: { width: 140, height: 24, borderRadius: 6 },
  content: { flex: 1, paddingHorizontal: 16, paddingTop: 8 },
  placeholder: { backgroundColor: '#E1E4E8', borderRadius: 6 },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEE',
  },
  cardBlock: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEE',
    gap: 8,
  },
  cardText: { flex: 1, marginLeft: 12, gap: 8 },
  avatar: { width: 48, height: 48, borderRadius: 24 },
  pillIcon: { width: 40, height: 40, borderRadius: 8 },
  alertHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  alertDot: { width: 12, height: 12, borderRadius: 6 },
  lineWide: { width: '80%', height: 14 },
  lineMedium: { width: '55%', height: 14 },
  lineNarrow: { width: '35%', height: 12 },
  tabBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#EEE',
  },
  tabItem: { width: 40, height: 24, borderRadius: 6 },
});

export default function LazyScreen({
  children,
  screenName = 'Unknown',
  petId,
  userId,
  skeleton = 'PetList',
}: Props) {
  return (
    <ErrorBoundary context={{ screenName, petId, userId }}>
      <Suspense fallback={<Fallback variant={skeleton} />}>{children}</Suspense>
    </ErrorBoundary>
  );
}
