import React from 'react';
import renderer, { act } from 'react-test-renderer';

import DoseLogConflictCard from '../DoseLogConflictCard';

describe('DoseLogConflictCard', () => {
  it('renders conflict details and emits resolution choice', () => {
    const onResolve = jest.fn();
    let tree: renderer.ReactTestRenderer;

    act(() => {
      tree = renderer.create(
        <DoseLogConflictCard
          conflict={{
            id: 'doseconflict:med-1:2026-12-19T08:00:00.000Z',
            medicationId: 'med-1',
            petId: 'pet-1',
            scheduledFor: '2026-12-19T08:00:00.000Z',
            idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
            status: 'open',
            local: {
              idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
              medicationId: 'med-1',
              petId: 'pet-1',
              scheduledFor: '2026-12-19T08:00:00.000Z',
              takenAt: '2026-12-19T08:05:00.000Z',
              state: 'taken',
              deviceId: 'device-a',
            },
            remote: {
              idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
              medicationId: 'med-1',
              petId: 'pet-1',
              scheduledFor: '2026-12-19T08:00:00.000Z',
              takenAt: '2026-12-19T08:15:00.000Z',
              state: 'taken',
              deviceId: 'device-b',
            },
          }}
          onResolve={onResolve}
        />,
      );
    });

    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('Dose sync conflict');
    expect(json).toContain('device-a');
    expect(json).toContain('device-b');

    act(() => {
      tree!.root.findByProps({ testID: 'dose-conflict-keep-local' }).props.onPress();
    });

    expect(onResolve).toHaveBeenCalledWith(
      'doseconflict:med-1:2026-12-19T08:00:00.000Z',
      'keep_local',
    );
  });
});
