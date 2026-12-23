# PayFlow admin panel

Angular 21 panel of PayFlow (payment orchestration and smart routing). It talks only to the
panel API of `payflow-server` (`http://localhost:4000/core`).

```bash
npm install
npm start                  # http://localhost:4200
npx ng build               # production build (must stay at zero errors / warnings)
npx ng test --watch=false  # unit tests (vitest + jsdom)
```

- Structure, ownership, page layout standard, services, models and every `pf-` component:
  [`../docs/FRONTEND.md`](../docs/FRONTEND.md)
- API shapes: [`../docs/CONTRACT.md`](../docs/CONTRACT.md) sections 4, 10, 13, 14 and 17.
