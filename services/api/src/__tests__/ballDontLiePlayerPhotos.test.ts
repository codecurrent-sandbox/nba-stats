import type { AxiosInstance } from 'axios';
import { BallDontLieAdapter } from '../adapters/balldontlie.js';

const knownPlayer = {
  id: 237,
  first_name: 'LeBron',
  last_name: 'James',
  position: 'F',
  height: '6-9',
  weight: '250',
  jersey_number: '23',
  college: null,
  country: 'USA',
  draft_year: 2003,
  draft_round: 1,
  draft_number: 1,
  team: {
    id: 1,
    conference: 'East',
    division: 'Atlantic',
    city: 'Boston',
    name: 'Celtics',
    full_name: 'Boston Celtics',
    abbreviation: 'BOS'
  }
};

function createAdapter(data: unknown): BallDontLieAdapter {
  const adapter = new BallDontLieAdapter('test-key');
  const client = (adapter as unknown as { client: AxiosInstance }).client;

  client.defaults.adapter = async (config) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  });

  return adapter;
}

describe('BallDontLieAdapter player photo URLs', () => {
  it('includes photoUrl for known and unknown players in list results', async () => {
    const adapter = createAdapter({
      data: [knownPlayer, { ...knownPlayer, id: 987654, first_name: 'Unknown' }],
      meta: { per_page: 2 }
    });

    const result = await adapter.getPlayers({ per_page: 2 });

    expect(result.data.map(({ id, photoUrl }) => ({ id, photoUrl }))).toEqual([
      { id: '237', photoUrl: null },
      { id: '987654', photoUrl: null }
    ]);
  });

  it('includes photoUrl for known players in detail results', async () => {
    const adapter = createAdapter({ data: knownPlayer });

    const result = await adapter.getPlayer('237');

    expect(result).toEqual(expect.objectContaining({ id: '237', photoUrl: null }));
  });
});
