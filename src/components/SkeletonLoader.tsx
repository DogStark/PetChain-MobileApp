import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View, ViewStyle } from 'react-native';

export type SkeletonScreenType =
  | 'PetList'
  | 'Appointments'
  | 'Medications'
  | 'HealthAlerts';

interface SkeletonLoaderProps {
  screen: SkeletonScreenType;
  style?: ViewStyle;
}

const usePulse = () => {
  const opacity = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.4, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return opacity;
};

const SkeletonLoader: React.FC<SkeletonLoaderProps> = ({ screen, style }) => {
  const opacity = usePulse();
  const rows = screen === 'PetList' ? 4 : 5;

  return (
    <View style={[styles.container, style]} testID={`skeleton-${screen}`}>
      <Animated.View style={[styles.header, { opacity }]} />
      {screen === 'HealthAlerts' && (
        <Animated.View style={[styles.banner, { opacity }]} />
      )}
      {Array.from({ length: rows }).map((_, i) => (
        <Animated.View key={i} style={[styles.card, { opacity }]}>
          {screen === 'PetList' && <View style={styles.avatar} />}
          <View style={styles.lines}>
            <View style={styles.lineWide} />
            <View style={styles.lineNarrow} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', padding: 16 },
  header: { height: 28, width: '55%', borderRadius: 6, backgroundColor: '#E0E0E0', marginBottom: 16 },
  banner: { height: 56, borderRadius: 8, backgroundColor: '#E0E0E0', marginBottom: 16 },
  card: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F5F5F5', borderRadius: 10, padding: 12, marginBottom: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#E0E0E0', marginRight: 12 },
  lines: { flex: 1 },
  lineWide: { height: 14, width: '70%', borderRadius: 4, backgroundColor: '#E0E0E0', marginBottom: 8 },
  lineNarrow: { height: 12, width: '45%', borderRadius: 4, backgroundColor: '#E0E0E0' },
});

export default SkeletonLoader;
