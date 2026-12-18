import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';

import { getStellarNetworkProfile } from '../config/stellarNetwork';
import type { Subscription, SubscriptionPlan, SubscriptionPlanDetails } from '../models/Payment';
import paymentService from '../services/paymentService';
import { getPublicKeyFromStoredSecret, getStoredSecret } from '../services/stellarAccountService';
import stellarPathPaymentService, {
  type PathPaymentAuditEntry,
  type PathPaymentQuote,
  type PreparedPayment,
} from '../services/stellarPathPaymentService';
import {
  canSignQuote,
  compareQuoteToSimulation,
  evaluateQuoteFreshness,
  simulateTransactionXdr,
  type Discrepancy,
  type TransactionSimulation,
} from '../services/transactionSimulation';

/**
 * One spoken sentence summarising the transaction, so a screen-reader user gets
 * the same review as a sighted one instead of a stream of separate labels.
 */
function buildReviewAccessibilityLabel(simulation: TransactionSimulation): string {
  const parts = [
    `Network ${simulation.network}`,
    `fee ${simulation.feeXlm} XLM`,
    simulation.memo.type === 'none' ? 'no memo' : `memo ${simulation.memo.value ?? ''}`,
    `${simulation.operationCount} operation${simulation.operationCount === 1 ? '' : 's'}`,
  ];
  for (const op of simulation.operations) {
    const amount = op.destinationAmount ? ` ${op.destinationAmount}` : '';
    const asset = op.destinationAsset ? ` ${op.destinationAsset}` : '';
    parts.push(`${op.type}${amount}${asset}`);
  }
  return `You are signing: ${parts.join(', ')}.`;
}

/**
 * Saved card as returned by the Stripe customer object (issue #1320).
 */
interface SavedPaymentMethod {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
}

const PaymentScreen: React.FC = () => {
  const navigation = useNavigation();
  const [plans, setPlans] = useState<SubscriptionPlanDetails[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [loading, setLoading] = useState(true);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlan | null>(null);
  const [sourceAssetCode, setSourceAssetCode] = useState('XLM');
  const [sourceAssetIssuer, setSourceAssetIssuer] = useState('');
  const [stellarPublicKey, setStellarPublicKey] = useState<string | null>(null);
  const [preparedPayment, setPreparedPayment] = useState<PreparedPayment | null>(null);
  const [quote, setQuote] = useState<PathPaymentQuote | null>(null);
  const [audits, setAudits] = useState<PathPaymentAuditEntry[]>([]);
  /**
   * Ticks once a second while a quote is on screen so the expiry countdown and
   * the disabled state of the confirm button stay truthful (issue #945).
   */
  const [now, setNow] = useState(() => Date.now());
  /**
   * Synchronous double-submit guard (issue #946). `submitting` is React state,
   * so a second tap in the same frame can still get past `disabled` before the
   * re-render lands. A ref flips immediately.
   */
  const submitLock = useRef(false);

  // Payment method management state (issue #1320).
  const [paymentMethods, setPaymentMethods] = useState<SavedPaymentMethod[]>([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodBusy, setMethodBusy] = useState(false);
  const [addingCard, setAddingCard] = useState(false);
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpMonth, setCardExpMonth] = useState('');
  const [cardExpYear, setCardExpYear] = useState('');
  const [cardCvc, setCardCvc] = useState('');

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const [fetchedPlans, fetchedSub, publicKey] = await Promise.all([
        paymentService.getPlans(),
        paymentService.getSubscription(),
        getPublicKeyFromStoredSecret(),
      ]);
      setPlans(fetchedPlans);
      setSubscription(fetchedSub);
      setStellarPublicKey(publicKey);
    } catch {
      Alert.alert('Error', 'Failed to load subscription plans. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPaymentMethods = useCallback(async () => {
    try {
      setMethodsLoading(true);
      const methods = await paymentService.getPaymentMethods();
      setPaymentMethods(methods);
    } catch {
      Alert.alert('Error', 'Failed to load saved payment methods. Please try again.');
    } finally {
      setMethodsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadPaymentMethods();
  }, [load, loadPaymentMethods]);

  // Only run the ticker while a quote is actually displayed.
  useEffect(() => {
    if (!quote) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [quote]);

  const networkProfile = useMemo(() => getStellarNetworkProfile(), []);

  /**
   * Decode the envelope that will actually be signed (issue #945).
   *
   * The previous screen displayed fields from the server-supplied quote and
   * then signed `preparedPayment.transactionXdr` — two different objects, never
   * cross-checked.
   */
  const simulation = useMemo<TransactionSimulation | null>(() => {
    if (!preparedPayment) return null;
    try {
      return simulateTransactionXdr(
        preparedPayment.transactionXdr,
        networkProfile.networkPassphrase,
      );
    } catch {
      return null;
    }
  }, [preparedPayment, networkProfile.networkPassphrase]);

  const discrepancies = useMemo<Discrepancy[]>(() => {
    if (!quote || !simulation) return [];
    return compareQuoteToSimulation(quote, simulation, networkProfile.network);
  }, [quote, simulation, networkProfile.network]);

  const freshness = useMemo(
    () => (quote ? evaluateQuoteFreshness(quote, now) : null),
    [quote, now],
  );

  const signDecision = useMemo(() => {
    if (!freshness) return { allowed: false, reason: 'No quote prepared yet.' };
    if (!simulation) {
      return {
        allowed: false,
        reason: 'This transaction could not be decoded for review, so it will not be signed.',
      };
    }
    return canSignQuote(freshness, discrepancies);
  }, [freshness, simulation, discrepancies]);

  const confirmDisabled = submitting || !signDecision.allowed;

  const currentPrice = useCallback((plan: SubscriptionPlanDetails) => {
    return plan.id === 'premium_annual' ? plan.priceAnnual : plan.priceMonthly;
  }, []);

  const handleAddCard = async () => {
    const number = cardNumber.replace(/\s+/g, '');
    const expMonth = Number(cardExpMonth);
    const expYear = Number(cardExpYear);

    if (number.length < 12) {
      Alert.alert('Invalid card', 'Enter a valid card number.');
      return;
    }
    if (!expMonth || expMonth < 1 || expMonth > 12) {
      Alert.alert('Invalid expiry', 'Enter a valid expiry month (1-12).');
      return;
    }
    if (!expYear || expYear < new Date().getFullYear()) {
      Alert.alert('Invalid expiry', 'Enter a valid expiry year.');
      return;
    }
    if (cardCvc.trim().length < 3) {
      Alert.alert('Invalid CVC', 'Enter the 3 or 4 digit security code.');
      return;
    }

    setMethodBusy(true);
    try {
      await paymentService.addPaymentMethod({
        number,
        expMonth,
        expYear,
        cvc: cardCvc.trim(),
      });
      setCardNumber('');
      setCardExpMonth('');
      setCardExpYear('');
      setCardCvc('');
      setAddingCard(false);
      await loadPaymentMethods();
      Alert.alert('Card added', 'Your payment method was saved to your Stripe customer.');
    } catch (error) {
      Alert.alert(
        'Could not add card',
        error instanceof Error ? error.message : 'Unable to save the payment method.',
      );
    } finally {
      setMethodBusy(false);
    }
  };

  const handleSetDefault = async (methodId: string) => {
    setMethodBusy(true);
    try {
      await paymentService.setDefaultPaymentMethod(methodId);
      await loadPaymentMethods();
    } catch (error) {
      Alert.alert(
        'Could not update default',
        error instanceof Error ? error.message : 'Unable to set the default payment method.',
      );
    } finally {
      setMethodBusy(false);
    }
  };

  const handleRemoveCard = (method: SavedPaymentMethod) => {
    Alert.alert(
      'Remove card',
      `Remove ${method.brand} ending in ${method.last4}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setMethodBusy(true);
            try {
              await paymentService.removePaymentMethod(method.id);
              await loadPaymentMethods();
            } catch (error) {
              Alert.alert(
                'Could not remove card',
                error instanceof Error ? error.message : 'Unable to remove the payment method.',
              );
            } finally {
              setMethodBusy(false);
            }
          },
        },
      ],
    );
  };

  const handlePrepareQuote = async (plan: SubscriptionPlan) => {
    const sourceCode = sourceAssetCode.trim().toUpperCase();
    const issuer = sourceAssetIssuer.trim();
    const sourceAccount = stellarPublicKey ?? (await getPublicKeyFromStoredSecret());

    if (!sourceAccount) {
      Alert.alert(
        'Stellar account required',
        'Save a Stellar secret key in Stellar Account before paying with a custom asset.',
      );
      return;
    }

    if (sourceCode !== 'XLM' && !issuer) {
      Alert.alert('Issuer required', 'Enter the issuer public key for non-XLM assets.');
      return;
    }

    setSelectedPlan(plan);
    setPreparing(true);
    try {
      const prepared = await stellarPathPaymentService.preparePathPayment({
        plan,
        sourceAsset: {
          code: sourceCode,
          issuer: sourceCode === 'XLM' ? undefined : issuer,
          type: sourceCode === 'XLM' ? 'native' : 'credit_alphanum4',
        },
        sourceAccountPublicKey: sourceAccount,
      });

      setPreparedPayment(prepared);
      setQuote(prepared.quote);
      setAudits(await stellarPathPaymentService.getPathPaymentAudits(prepared.payment.id));
      Alert.alert(
        'Quote ready',
        prepared.quote.mode === 'path'
          ? 'A conversion path was found. Review the rate and fee before confirming.'
          : 'No conversion path was found, so the quote falls back to a direct XLM payment.',
      );
    } catch (error) {
      Alert.alert(
        'Quote failed',
        error instanceof Error ? error.message : 'Unable to prepare the Stellar payment.',
      );
    } finally {
      setPreparing(false);
    }
  };

  const handleConfirmPayment = async () => {
    if (!preparedPayment || !quote) return;

    // Issue #946: refuse a second entry synchronously. `submitting` state alone
    // leaves a window in which a rapid second tap is still accepted.
    if (submitLock.current) return;

    // Issue #945: re-evaluate at the moment of signing rather than trusting the
    // last render. The ticker may not have fired since the quote lapsed.
    const freshNow = evaluateQuoteFreshness(quote, Date.now());
    const decision = simulation
      ? canSignQuote(freshNow, discrepancies)
      : { allowed: false, reason: 'This transaction could not be decoded for review.' };

    if (!decision.allowed) {
      Alert.alert('Cannot sign', decision.reason);
      return;
    }

    submitLock.current = true;
    setSubmitting(true);
    try {
      await stellarPathPaymentService.submitPreparedPayment(preparedPayment);
      Alert.alert('Payment submitted', 'Your subscription payment was submitted.');
      setPreparedPayment(null);
      setQuote(null);
      setAudits([]);
      await load();
    } catch (error) {
      Alert.alert(
        'Payment failed',
        error instanceof Error ? error.message : 'Unable to submit the Stellar payment.',
      );
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Subscription & Payment</Text>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Payment methods</Text>
        {methodsLoading ? (
          <ActivityIndicator />
        ) : paymentMethods.length === 0 ? (
          <Text style={styles.muted}>No saved cards yet.</Text>
        ) : (
          paymentMethods.map((method) => (
            <View key={method.id} style={styles.cardRow}>
              <View style={styles.cardInfo}>
                <Text style={styles.cardLabel}>
                  {method.brand.toUpperCase()} •••• {method.last4}
                </Text>
                <Text style={styles.muted}>
                  Expires {String(method.expMonth).padStart(2, '0')}/{method.expYear}
                </Text>
                {method.isDefault ? (
                  <Text style={styles.defaultBadge}>Default payment method</Text>
                ) : null}
              </View>
              <View style={styles.cardActions}>
                {!method.isDefault ? (
                  <TouchableOpacity
                    style={styles.smallButton}
                    disabled={methodBusy}
                    onPress={() => void handleSetDefault(method.id)}
                  >
                    <Text style={styles.smallButtonText}>Set default</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={styles.smallButton}
                  disabled={methodBusy}
                  onPress={() => handleRemoveCard(method)}
                >
                  <Text style={styles.smallButtonText}>Remove</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        )}

        {addingCard ? (
          <View style={styles.addCardForm}>
            <TextInput
              style={styles.input}
              placeholder="Card number"
              keyboardType="number-pad"
              value={cardNumber}
              onChangeText={setCardNumber}
            />
            <View style={styles.expiryRow}>
              <TextInput
                style={[styles.input, styles.expiryInput]}
                placeholder="MM"
                keyboardType="number-pad"
                maxLength={2}
                value={cardExpMonth}
                onChangeText={setCardExpMonth}
              />
              <TextInput
                style={[styles.input, styles.expiryInput]}
                placeholder="YYYY"
                keyboardType="number-pad"
                maxLength={4}
                value={cardExpYear}
                onChangeText={setCardExpYear}
              />
              <TextInput
                style={[styles.input, styles.expiryInput]}
                placeholder="CVC"
                keyboardType="number-pad"
                maxLength={4}
                value={cardCvc}
                onChangeText={setCardCvc}
              />
            </View>
            <View style={styles.cardActions}>
              <TouchableOpacity
                style={styles.smallButton}
                disabled={methodBusy}
                onPress={() => void handleAddCard()}
              >
                <Text style={styles.smallButtonText}>Save card</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.smallButton}
                disabled={methodBusy}
                onPress={() => setAddingCard(false)}
              >
                <Text style={styles.smallButtonText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <TouchableOpacity
            style={styles.primaryButton}
            disabled={methodBusy}
            onPress={() => setAddingCard(true)}
          >
            <Text style={styles.primaryButtonText}>Add card</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Plans</Text>
        {plans.map((plan) => (
          <View key={plan.id} style={styles.planRow}>
            <Text style={styles.planName}>{plan.name}</Text>
            <Text style={styles.muted}>{currentPrice(plan)}</Text>
            <TouchableOpacity
              style={styles.smallButton}
              disabled={preparing}
              onPress={() => void handlePrepareQuote(plan.id as SubscriptionPlan)}
            >
              <Text style={styles.smallButtonText}>Select</Text>
            </TouchableOpacity>
          </View>
        ))}
      </View>

      {quote && simulation ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Review payment</Text>
          <Text style={styles.muted}>{buildReviewAccessibilityLabel(simulation)}</Text>
          {discrepancies.map((d, i) => (
            <Text key={i} style={styles.warning}>
              {d.message}
            </Text>
          ))}
          {!signDecision.allowed ? (
            <Text style={styles.warning}>{signDecision.reason}</Text>
          ) : null}
          <TouchableOpacity
            style={[styles.primaryButton, confirmDisabled && styles.disabledButton]}
            disabled={confirmDisabled}
            onPress={() => void handleConfirmPayment()}
          >
            <Text style={styles.primaryButtonText}>
              {submitting ? 'Submitting…' : 'Confirm payment'}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {audits.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Audit log</Text>
          {audits.map((entry) => (
            <Text key={entry.id} style={styles.muted}>
              {entry.status}
            </Text>
          ))}
        </View>
      ) : null}

      <TouchableOpacity
        style={styles.smallButton}
        onPress={() => navigation.navigate('Settings' as never)}
      >
        <Text style={styles.smallButtonText}>Back to Settings</Text>
      </TouchableOpacity>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 22, fontWeight: '700', marginBottom: 16 },
  section: { marginBottom: 24 },
  sectionTitle: { fontSize: 16, fontWeight: '600', marginBottom: 8 },
  muted: { color: '#666' },
  warning: { color: '#b00020', marginTop: 4 },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#ddd',
  },
  cardInfo: { flex: 1 },
  cardLabel: { fontWeight: '600' },
  defaultBadge: { color: '#0a7', fontWeight: '600', marginTop: 2 },
  cardActions: { flexDirection: 'row', gap: 8 },
  smallButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#eee',
  },
  smallButtonText: { fontWeight: '600' },
  primaryButton: {
    marginTop: 12,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: '#111',
    alignItems: 'center',
  },
  primaryButtonText: { color: '#fff', fontWeight: '700' },
  disabledButton: { opacity: 0.5 },
  addCardForm: { marginTop: 12 },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#ccc',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  expiryRow: { flexDirection: 'row', gap: 8 },
  expiryInput: { flex: 1 },
  planRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  planName: { fontWeight: '600' },
});

export default PaymentScreen;
