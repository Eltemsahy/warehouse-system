# Warehouse Administration Frontend

The `web-admin` app is an independent React + TypeScript + Vite package for warehouse operators and administrators.

## Development

From the repository root:

```bash
npm run web:install
npm run web:dev
```

The development server uses `http://localhost:5173` and proxies `/api` to `http://localhost:3000` by default.

## Validation

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Frontend tests live under `tests/unit/`, separated from application source files in `src/`.
