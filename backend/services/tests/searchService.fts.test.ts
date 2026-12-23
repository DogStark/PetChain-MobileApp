jest.mock('../../src/db', () => ({
  query: jest.fn(),
}));

jest.mock('../../config', () => ({
  __esModule: true,
  default: { elasticsearch: { url: null } },
}));

jest.mock('@elastic/elasticsearch', () => ({
  Client: jest.fn(),
}));

import { query as dbQuery } from '../../src/db';
import { INDICES, search } from '../searchService';

const mockDbQuery = dbQuery as jest.Mock;

describe('searchService medical records FTS fallback', () => {
  beforeEach(() => {
    mockDbQuery.mockReset();
  });

  it('uses the search_vector FTS index and ranks results by ts_rank', async () => {
    mockDbQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'mr-1',
            pet_id: 'pet-1',
            diagnosis: 'Canine flu',
            treatment: 'Rest',
            notes: 'Monitor',
            rank: 0.42,
          },
        ],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [{ total: 1 }], rowCount: 1 });

    const result = await search('canine flu', {
      indices: [INDICES.medicalRecords],
      from: 10,
      size: 5,
    });

    expect(mockDbQuery).toHaveBeenCalledTimes(2);

    const [sql, params] = mockDbQuery.mock.calls[0];
    expect(sql).toContain('mr.search_vector @@ plainto_tsquery');
    expect(sql).toContain('ts_rank(mr.search_vector');
    expect(sql).toContain('ORDER BY');
    expect(sql).toContain('OFFSET $2 LIMIT $3');
    expect(params).toEqual(['canine flu', 10, 5]);

    const [countSql, countParams] = mockDbQuery.mock.calls[1];
    expect(countSql).toContain('COUNT(*)::int AS total');
    expect(countSql).toContain('mr.search_vector @@ plainto_tsquery');
    expect(countParams).toEqual(['canine flu']);

    expect(result.total).toBe(1);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({
      id: 'mr-1',
      index: INDICES.medicalRecords,
      score: 0.42,
    });
  });

  it('supports pagination parameters for medical record FTS queries', async () => {
    mockDbQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ total: 23 }], rowCount: 1 });

    const result = await search('checkup', {
      indices: [INDICES.medicalRecords],
      from: 20,
      size: 10,
    });

    const [, params] = mockDbQuery.mock.calls[0];
    expect(params).toEqual(['checkup', 20, 10]);
    expect(result.total).toBe(23);
    expect(result.hits).toEqual([]);
  });
});
