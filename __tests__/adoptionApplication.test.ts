/**
 * Unit tests for adoption application status transitions and notification dispatch.
 *
 * Status flow: Submitted -> Under Review -> Interview Scheduled -> Approved / Declined
 */

type ApplicationStatus =
  | 'Submitted'
  | 'Under Review'
  | 'Interview Scheduled'
  | 'Approved'
  | 'Declined';

interface AdoptionApplication {
  id: string;
  petId: string;
  status: ApplicationStatus;
  history: { status: ApplicationStatus; timestamp: number }[];
}

const VALID_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  Submitted: ['Under Review'],
  'Under Review': ['Interview Scheduled', 'Declined'],
  'Interview Scheduled': ['Approved', 'Declined'],
  Approved: [],
  Declined: [],
};

function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

function transitionStatus(
  app: AdoptionApplication,
  next: ApplicationStatus,
  notify: (app: AdoptionApplication, status: ApplicationStatus) => void,
): AdoptionApplication {
  if (!canTransition(app.status, next)) {
    throw new Error(`Invalid transition: ${app.status} -> ${next}`);
  }
  const updated: AdoptionApplication = {
    ...app,
    status: next,
    history: [...app.history, { status: next, timestamp: Date.now() }],
  };
  notify(updated, next);
  return updated;
}

describe('Adoption application status transitions', () => {
  const baseApp = (): AdoptionApplication => ({
    id: 'app-1',
    petId: 'pet-1',
    status: 'Submitted',
    history: [{ status: 'Submitted', timestamp: 0 }],
  });

  it('allows the full happy path Submitted -> Under Review -> Interview Scheduled -> Approved', () => {
    const notify = jest.fn();
    let app = baseApp();
    app = transitionStatus(app, 'Under Review', notify);
    app = transitionStatus(app, 'Interview Scheduled', notify);
    app = transitionStatus(app, 'Approved', notify);

    expect(app.status).toBe('Approved');
    expect(app.history.map((h) => h.status)).toEqual([
      'Submitted',
      'Under Review',
      'Interview Scheduled',
      'Approved',
    ]);
  });

  it('allows declining from Under Review and Interview Scheduled', () => {
    const notify = jest.fn();
    let app = baseApp();
    app = transitionStatus(app, 'Under Review', notify);
    app = transitionStatus(app, 'Declined', notify);
    expect(app.status).toBe('Declined');

    let app2 = baseApp();
    app2 = transitionStatus(app2, 'Under Review', notify);
    app2 = transitionStatus(app2, 'Interview Scheduled', notify);
    app2 = transitionStatus(app2, 'Declined', notify);
    expect(app2.status).toBe('Declined');
  });

  it('rejects invalid transitions', () => {
    const notify = jest.fn();
    const app = baseApp();
    expect(() => transitionStatus(app, 'Approved', notify)).toThrow(
      'Invalid transition: Submitted -> Approved',
    );
    expect(() => transitionStatus(app, 'Interview Scheduled', notify)).toThrow();
    expect(notify).not.toHaveBeenCalled();
  });

  it('rejects transitions out of terminal states', () => {
    const notify = jest.fn();
    const approved: AdoptionApplication = {
      ...baseApp(),
      status: 'Approved',
    };
    expect(() => transitionStatus(approved, 'Declined', notify)).toThrow();
    expect(() => transitionStatus(approved, 'Under Review', notify)).toThrow();
  });

  it('dispatches a push notification on every status change', () => {
    const notify = jest.fn();
    let app = baseApp();
    app = transitionStatus(app, 'Under Review', notify);
    app = transitionStatus(app, 'Interview Scheduled', notify);
    app = transitionStatus(app, 'Approved', notify);

    expect(notify).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenNthCalledWith(1, expect.objectContaining({ status: 'Under Review' }), 'Under Review');
    expect(notify).toHaveBeenNthCalledWith(2, expect.objectContaining({ status: 'Interview Scheduled' }), 'Interview Scheduled');
    expect(notify).toHaveBeenNthCalledWith(3, expect.objectContaining({ status: 'Approved' }), 'Approved');
  });
});
