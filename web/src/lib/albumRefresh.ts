import type { ImmichAsset } from './photoOrder'

/** Reconciles the screensaver's album with a freshly fetched photo list.
 * The photo on screen keeps its slot when it is still in the album; otherwise
 * the screensaver moves to the next photo that survived after it. Returns -1
 * when no photos are left so the screensaver can stop showing photos. */
export function albumAfterRefresh(
  current: ImmichAsset[],
  currentIndex: number,
  fresh: ImmichAsset[],
): { photos: ImmichAsset[]; index: number } {
  if (fresh.length === 0) return { photos: [], index: -1 }

  const displayed = current[currentIndex]
  const keptIndex = displayed
    ? fresh.findIndex((photo) => photo.id === displayed.id)
    : -1
  if (keptIndex >= 0) return { photos: fresh, index: keptIndex }

  // The photo on screen was removed: move to the next survivor after it.
  if (displayed) {
    for (let offset = 1; offset <= current.length; offset++) {
      const candidate = current[(currentIndex + offset) % current.length]
      const candidateIndex = fresh.findIndex((photo) => photo.id === candidate.id)
      if (candidateIndex >= 0) return { photos: fresh, index: candidateIndex }
    }
  }
  return { photos: fresh, index: 0 }
}
