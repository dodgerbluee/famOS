# Horizon frontend

React 19, TypeScript, Vite and Tailwind 4. See the [main README](../README.md) for running the whole app.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on port 5173, using the API on port 8080 |
| `npm test` | Fast tests of the logic in `src/` |
| `npm run test:browser` | Clicks through the built app against a real server and checks accessibility |
| `npm run lint` / `npm run build` | Lint; type-check and build into `dist/` |

## Where things are

- `src/lib/query.ts` loads and caches data. Pages use `useQuery(url, load)`; live messages from the server mark data as old in `QuerySync` (`src/App.tsx`).
- `src/components/ui/` has the shared parts: `Dialog`, `Select`, `askConfirm`, `toastError`, and the loading, empty and error states. Use these instead of making new ones.
- `src/family.css` has the shared `hz-*` styles. The rest is in `src/styles/`, with colours and sizes in `theme.css`. Use the `wall:` prefix for sizes on a wall screen.
- `src/lib/display.ts` holds the household's clock, units, week start and currency. Format through `lib/timezone.tsx` and `lib/money.ts` so those are followed.
- `src/components/layout/Allowed.tsx` keeps a page from people without permission for it. The server checks again.
- Wall screens stay open for weeks: stop timers and video when a page is hidden, and make anything tappable at least 44 px.
