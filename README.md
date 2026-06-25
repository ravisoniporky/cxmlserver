# Porky cXML PunchOut Server

A minimal Node.js/Express server that implements the supplier side of a
cXML `PunchOutSetupRequest` / `PunchOutSetupResponse` exchange, modeled on
the Birchstreet request sample you provided.

## What it does

1. Buyer's procurement system (e.g. Birchstreet) sends an HTTP `POST` with
   a cXML `PunchOutSetupRequest` body to your endpoint.
2. The server parses it, pulls out the `UserEmail` extrinsic, and replies
   with a cXML `PunchOutSetupResponse` whose `StartPage/URL` is:

   ```
   https://npm.porky.com/cxml_porky/?useremail=<shopper's email, URL-encoded>
   ```

3. The buyer's browser is then redirected to that URL to start shopping.
   A `GET` handler on the same path serves a placeholder landing page so
   the URL resolves to something — swap it for your real catalog UI.

Per the cXML spec, **Response documents don't include a `<Header>`** (they
travel back over the same HTTP connection as the request, so credentials
don't need to be restated) — that's why the sample `supplier_response_1_.xml`
you shared only has `<Status>` + `<PunchOutSetupResponse>`, and this server
follows the same shape.

## Files

- `server.js` — the whole server.
- `test/sample-request.xml` — a corrected copy of the Birchstreet sample
  (the upload had a few OCR-style typos like `ame` for `name` and
  `ntonio` for `Antonio`) — useful for local testing with curl.

## Setup

```bash
npm install
npm start          # listens on port 3000 by default
```

Environment variables (optional, all have sensible defaults):

| Variable               | Default                              | Purpose                                   |
|-------------------------|---------------------------------------|--------------------------------------------|
| `PORT`                  | `3000`                                | HTTP port to listen on                     |
| `START_PAGE_BASE_URL`   | `https://npm.porky.com/cxml_porky/`  | Base URL returned in `StartPage/URL`       |

## Testing locally

```bash
curl -X POST http://localhost:3000/cxml_porky/ \
  -H "Content-Type: text/xml" \
  --data-binary @test/sample-request.xml
```

Expected response:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE cXML SYSTEM "http://xml.cxml.org/schemas/cXML/1.2.040/cXML.dtd">
<cXML payloadID="..." timestamp="...">
<Response>
  <Status code="200" text="success"/>
  <PunchOutSetupResponse>
    <StartPage>
      <URL>https://npm.porky.com/cxml_porky/?useremail=ragarcia%40hyatt.com</URL>
    </StartPage>
  </PunchOutSetupResponse>
</Response>
</cXML>
```

## Notes on the "Identity / Name / Address" details you gave me

You mentioned:

```
NetworkId: Porky_GT
Name: Porky GreenStreet
Address: Receiving Dock, 400 Port Carteret Dr, Carteret, NJ 07008, US
```

I've stored these as the `SUPPLIER_IDENTITY` constant at the top of
`server.js`. They don't appear inside the cXML *response* itself, because —
per spec — `PunchOutSetupResponse` only ever carries `Status` and
`StartPage/URL`; there's no Header or address field in that document.

What I *did* do with this info:
- `Porky_GT` is treated as the value Birchstreet should put in
  `Header/To/Credential/Identity` when addressing you. The server logs a
  warning (but doesn't reject the request) if an inbound request is
  addressed to a different identity — useful for catching
  misconfiguration during onboarding.
- The name/address show up on the placeholder Start Page as a friendly
  label.

If you actually need this address to flow into a different document (for
example, a `Contact` element on an `OrderRequest` or `InvoiceDetail`
later in the flow, or in your own internal routing/config), let me know
and I can wire it in there — just didn't want to put fields where the
cXML spec doesn't define them.

## Security note (read before going to production)

Right now the server does **not** verify the buyer's
`Header/Sender/Credential/SharedSecret` against a known value — anyone
who can reach the endpoint can complete a PunchOut setup. There's a
`KNOWN_BUYER_SECRETS` map in `server.js` ready for you to fill in once
Birchstreet gives you the shared secret they'll send (e.g.
`{ 'Hyatt_Properties': '123hyatt321' }`); uncomment the entry and the
server will reject any request whose shared secret doesn't match.

Also recommended before going live:
- Put this behind HTTPS/TLS (terminate at a reverse proxy/load balancer
  if needed — cXML requires `https://` for production).
- Log `payloadID` values to detect/reject replay of the same request.
- Consider rate-limiting the endpoint.
