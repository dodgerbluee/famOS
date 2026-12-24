import { christmasAssetUrl, isLivingRoomName, type ChristmasMode } from '../../lib/christmas.ts';
import type { Photo } from './model';

export function christmasSceneSrc(photo: Photo | undefined, roomName: string | undefined, mode: ChristmasMode) {
  if (!photo) return undefined;
  const morning = mode === 'day';
  if (photo.room == null) return christmasAssetUrl(morning ? 'day' : 'eve');
  if (isLivingRoomName(photo.name) || isLivingRoomName(roomName)) {
    return christmasAssetUrl(morning ? 'living-day' : 'living-eve');
  }
  return undefined;
}

export function christmasFixtureY(name: string, y: number, christmasLiving: boolean) {
  return christmasLiving && /fireplace|fire place/i.test(name) ? 76 : y;
}
