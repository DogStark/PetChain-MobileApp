import { notificationService } from './notificationService';
import { authService } from './authService';

describe('notificationService token rotation on security events', () => {
  const originalToken = 'push-token-original';
  const rotatedToken = 'push-token-rotated';

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(notificationService, 'getCurrentToken').mockResolvedValue(originalToken);
    jest.spyOn(notificationService, 'deregisterToken').mockResolvedValue(undefined);
    jest.spyOn(notificationService, 'registerToken').mockResolvedValue(undefined);
    jest.spyOn(notificationService, 'rotateToken').mockResolvedValue(rotatedToken);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deregisters and re-registers the push token on password change', async () => {
    jest.spyOn(authService, 'changePassword').mockResolvedValue(undefined);

    await authService.changePassword('old-password', 'new-password');

    expect(notificationService.deregisterToken).toHaveBeenCalledWith(originalToken);
    expect(notificationService.rotateToken).toHaveBeenCalled();
    expect(notificationService.registerToken).toHaveBeenCalledWith(rotatedToken);
  });

  it('removes the push token from the backend receipt table on session revocation', async () => {
    jest.spyOn(authService, 'revokeSession').mockResolvedValue(undefined);

    await authService.revokeSession('session-id');

    expect(notificationService.deregisterToken).toHaveBeenCalledWith(originalToken);
  });

  it('registers the new token silently without user action', async () => {
    jest.spyOn(authService, 'changePassword').mockResolvedValue(undefined);

    await authService.changePassword('old-password', 'new-password');

    expect(notificationService.registerToken).toHaveBeenCalledTimes(1);
    expect(notificationService.registerToken).toHaveBeenCalledWith(rotatedToken);
  });
});
