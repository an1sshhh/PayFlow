# PayFlow admin

Follow the [setup and service guide](scripts/README.md) for the API, email service and database.

## Start the API and Angular

With dependencies and environment files in place, open two terminals in `payflow-admin`.
Run the API in the first terminal.

```bash
cd server
npm start
```

Run Angular in the second terminal.

```bash
npm start
```

Open `http://localhost:4200/`. The Angular dev server proxies `/api` to port 3001.
OTP delivery uses the separately configured email service and SMTP mailbox.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
npm run build
```

The API serves the compiled panel from `server/dist/`. Angular reads its encryption settings directly from the API environment.

## Running unit tests

Run the Angular tests with the API environment configured.

```bash
npm test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
