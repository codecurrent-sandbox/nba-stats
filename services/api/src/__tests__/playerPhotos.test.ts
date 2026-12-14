import { withPlayerPhotoUrl } from '../utils/playerPhotos.js';

describe('player photo URL mapping', () => {
  it('marks known and unknown players unavailable in list results without a verified mapping', () => {
    const players = [{ id: '237' }, { id: 'unknown-player' }].map(withPlayerPhotoUrl);

    expect(players).toEqual([
      { id: '237', photoUrl: null },
      { id: 'unknown-player', photoUrl: null }
    ]);
  });

  it('marks a known player unavailable in detail results without a verified mapping', () => {
    expect(withPlayerPhotoUrl({ id: '237', firstName: 'LeBron', lastName: 'James' })).toEqual({
      id: '237',
      firstName: 'LeBron',
      lastName: 'James',
      photoUrl: null
    });
  });

  it('returns null for IDs that resemble inherited object properties', () => {
    expect(withPlayerPhotoUrl({ id: 'toString' }).photoUrl).toBeNull();
  });
});
