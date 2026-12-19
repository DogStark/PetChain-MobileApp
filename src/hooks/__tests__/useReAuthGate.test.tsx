import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useReAuthGate, resetReAuthGateForTests } from '../useReAuthGate';

const mockAuthenticateAsync = jest.fn();
const mockHasHardwareAsync = jest.fn();
const mockIsEnrolledAsync = jest.fn();
const mockVerifyPin = jest.fn();

jest.mock('expo-local-authentication', () => ({
  authenticateAsync: (...args: any[]) => mockAuthenticateAsync(...args),
  hasHardwareAsync: (...args: any[]) => mockHasHardwareAsync(...args),
  isEnrolledAsync: (...args: any[]) => mockIsEnrolledAsync(...args),
}));

jest.mock('../../services/authService', () => ({
  verifyPin: (...args: any[]) => mockVerifyPin(...args),
}));

function Harness() {
  const gate = useReAuthGate('TestGate', { promptMessage: 'Authenticate' });
  return (
    <>
      <status>{gate.status}</status>
      <error>{gate.error ?? ''}</error>
      <pin>{gate.pin}</pin>
      <unlocked>{gate.isUnlocked ? 'yes' : 'no'}</unlocked>
      <submit onPress={() => void gate.submitPin('1234')} />
      <retry onPress={gate.retryBiometric} />
    </>
  );
}

describe('useReAuthGate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetReAuthGateForTests();
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
  });

  it('prompts on mount and unlocks on biometric success', async () => {
    mockAuthenticateAsync.mockResolvedValue({ success: true });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<Harness />);
    });

    expect(mockAuthenticateAsync).toHaveBeenCalled();
    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('"unlocked":"yes"');
  });

  it('falls back to PIN after 3 biometric failures and unlocks on correct PIN', async () => {
    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'authentication_failed' });
    mockVerifyPin.mockResolvedValue(true);

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<Harness />);
    });

    // 1st failure -> locked
    expect(JSON.stringify(tree!.toJSON())).toContain('"status":"locked"');

    // retry #2
    await act(async () => {
      (tree!.root.findByType('retry' as any).props as any).onPress();
    });
    expect(JSON.stringify(tree!.toJSON())).toContain('"status":"locked"');

    // retry #3 -> pin fallback
    await act(async () => {
      (tree!.root.findByType('retry' as any).props as any).onPress();
    });
    expect(JSON.stringify(tree!.toJSON())).toContain('"status":"pin"');

    await act(async () => {
      (tree!.root.findByType('submit' as any).props as any).onPress();
    });
    expect(mockVerifyPin).toHaveBeenCalledWith('1234');
    expect(JSON.stringify(tree!.toJSON())).toContain('"unlocked":"yes"');
  });
});
