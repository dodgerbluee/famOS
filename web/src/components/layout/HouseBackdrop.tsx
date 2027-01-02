import { useState } from 'react';

/** The family's own photo of the house behind Home, and softly behind the pages that share its look. */
export function HouseBackdrop({ photo, sky, soft }: { photo: string; sky: string; soft: boolean }) {
  const [loaded, setLoaded] = useState('');
  return (
    <div className="house-backdrop" aria-hidden="true" data-soft={soft} data-sky={sky}>
      {photo && <img src={photo} alt="" data-loaded={loaded === photo} onLoad={() => setLoaded(photo)} />}
    </div>
  );
}
