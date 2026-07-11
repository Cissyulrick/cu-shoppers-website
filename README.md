# C&U Shoppers & Shippers UK

A self-contained company website with a first-run administrator account, password-protected product uploads, and public product search.

## Run it

1. Install a current Node.js LTS release if necessary.
2. In this folder, run `npm start`.
3. Open `http://localhost:3000`.
4. Select **Admin** to create the first administrator account, then upload CSV, TSV, or JSON data.

The data and password hash are persisted locally in `work/portal-data.json`. For a live production launch, deploy this project on a server with HTTPS and use a managed database and identity provider.
