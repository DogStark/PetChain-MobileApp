import {
  DEPRECATED_CHANNEL_IDS,
  V1_CHANNEL_IDS,
  migrateNotificationChannels,
  reRegisterSubscriptions,
} from './notificationService';

describe('notification channel migration (#1311)', () => {
  const deprecated = ['petchain.medication', 'petchain.appointment', 'petchain.sos'];
  const v1 = ['petchain.medication.v1', 'petchain.appointment.v1', 'petchain.sos.v1'];

  it('exposes the deprecated and v1 channel id sets', () => {
    expect(DEPRECATED_CHANNEL_IDS).toEqual(expect.arrayContaining(deprecated));
    expect(V1_CHANNEL_IDS).toEqual(expect.arrayContaining(v1));
  });

  it('deletes deprecated channels and creates v1 channels on launch', async () => {
    const deleteChannel = jest.fn().mockResolvedValue(undefined);
    const createChannel = jest.fn().mockResolvedValue(undefined);

    await migrateNotificationChannels({ deleteChannel, createChannel });

    for (const id of deprecated) {
      expect(deleteChannel).toHaveBeenCalledWith(id);
    }
    for (const id of v1) {
      expect(createChannel).toHaveBeenCalledWith(id);
    }
  });

  it('re-registers existing subscriptions against v1 channel ids', async () => {
    const subscriptions = [
      { id: 'sub-1', channelId: 'petchain.medication' },
      { id: 'sub-2', channelId: 'petchain.appointment' },
      { id: 'sub-3', channelId: 'petchain.sos' },
      { id: 'sub-4', channelId: 'petchain.medication.v1' },
    ];
    const register = jest.fn().mockResolvedValue(undefined);

    const result = await reRegisterSubscriptions(subscriptions, { register });

    expect(register).toHaveBeenCalledWith({ id: 'sub-1', channelId: 'petchain.medication.v1' });
    expect(register).toHaveBeenCalledWith({ id: 'sub-2', channelId: 'petchain.appointment.v1' });
    expect(register).toHaveBeenCalledWith({ id: 'sub-3', channelId: 'petchain.sos.v1' });
    expect(register).toHaveBeenCalledWith({ id: 'sub-4', channelId: 'petchain.medication.v1' });
    expect(result).toHaveLength(4);
  });

  it('is idempotent when run multiple times', async () => {
    const deleteChannel = jest.fn().mockResolvedValue(undefined);
    const createChannel = jest.fn().mockResolvedValue(undefined);

    await migrateNotificationChannels({ deleteChannel, createChannel });
    await migrateNotificationChannels({ deleteChannel, createChannel });

    expect(deleteChannel).toHaveBeenCalledTimes(deprecated.length * 2);
    expect(createChannel).toHaveBeenCalledTimes(v1.length * 2);
  });
});
