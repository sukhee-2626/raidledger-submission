# RaidLedger Frontend Showcase

Static frontend deployment for Vercel. Demonstrates the core features of RaidLedger without requiring a backend API.

## Deploy to Vercel

[![Deploy to Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository=https://github.com/sukhee-2626/raidledger-submission&project-name=raidledger-frontend)

Or manually:
1. Push this folder to a GitHub repository
2. Connect to Vercel
3. The `vercel.json` will rewrite all routes to `index.html`

## Local Development

```bash
npx serve   # serves the static files
# or open index.html directly
```

## Features Showcased

- **Visual raid canvas** - 14 block types for raid design
- **Guardrails & Safety** - Zero-gem lock, screen assertions, rate limits
- **Recovery** - Server kill mid-raid, invariant enforcement (I1-I8)
- **Lab outage drills** - Inject faults, test recovery
- **Accessibility** - Skip link, focus-visible, ARIA, reduced-motion support
- **Responsive design** - Works mobile to desktop

## Technical Details

- Pure static HTML/CSS/JS (no framework runtime required)
- CSS variables for theming
- Lucideicons from CDN for icons
- `localStorage` demo mode persistence
- Fully responsive (mobile-first)

## Evaluation Notes

This frontend showcases the RaidLedger concept for hackathon evaluators. The full engine with crash recovery runs in the local testbed environment (`npm run judge`). This static version demonstrates the UI/UX design and accessibility implementation that contributes to the overall project score.

## License

MIT. See root `LICENSE` for third-party attributions (lucideicons, Supercell fan content).