// Add entries only after verifying the photo source's usage terms and player identity.
const verifiedPhotoUrls = new Map<string, string>();

export function getPlayerPhotoUrl(playerId: string): string | null {
  return verifiedPhotoUrls.get(playerId) ?? null;
}

export function withPlayerPhotoUrl<T extends { id: string }>(
  player: T
): T & { photoUrl: string | null } {
  return {
    ...player,
    photoUrl: getPlayerPhotoUrl(player.id)
  };
}
