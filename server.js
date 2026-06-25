/**
 * Porky Products — cXML PunchOut Setup server
 * --------------------------------------------
 * Accepts a cXML <PunchOutSetupRequest> (as sent by a buyer's procurement
 * system, e.g. Birchstreet) over HTTP POST, and replies with a cXML
 * <PunchOutSetupResponse> containing a StartPage URL the shopper's browser
 * is redirected to. The shopper's email address (from the request's
 * UserEmail Extrinsic) is appended to that URL as a query parameter.
 *
 * Per the cXML spec, a Response document does NOT include a <Header>
 * element (it travels back on the same HTTP connection as the request, so
 * re-stating credentials isn't required). See cXML Reference Guide.
 */

const express = require('express');
const { XMLParser } = require('fast-xml-parser');

const app = express();
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Supplier identity / configuration
// ---------------------------------------------------------------------------
// This is how Porky is known to buyers on the cXML network (the value
// buyers will put in Header/To/Credential/Identity when addressing Porky).
// It's not part of the Response payload itself (Responses have no Header),
// but it's used below for logging/sanity-checking inbound requests.
const SUPPLIER_IDENTITY = {
  networkId: 'Porky_GT',
  name: 'Porky GreenStreet',
  address: {
    deliverTo: 'Receiving Dock',
    street: '400 Port Carteret Dr',
    city: 'Carteret',
    state: 'NJ',
    postalCode: '07008',
    country: 'US',
  },
};

// The page the shopper's browser is redirected to once PunchOut setup
// succeeds. The shopper's email is appended as ?useremail=...
const START_PAGE_BASE_URL = process.env.START_PAGE_BASE_URL || 'https://npm.porky.com/cxml_server/';

// Optional: known buyer Sender credentials (Header/Sender/Credential),
// used to authenticate inbound requests. Add an entry per trading partner
// as you onboard them. Leave empty to skip shared-secret validation
// (fine for initial testing, NOT recommended once you go to production).
//   Example: { 'Hyatt_Properties': '123hyatt321' }
const KNOWN_BUYER_SECRETS = {
  // 'Hyatt_Properties': '123hyatt321',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// cXML always arrives as an XML body — capture it raw, regardless of the
// exact content-type the buyer's system sends (text/xml, application/xml,
// and even text/plain are all seen in the wild).
app.use(
  express.text({
    type: ['text/xml', 'application/xml', 'text/plain', '*/*'],
    limit: '2mb',
  })
);

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
});

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Strip the DOCTYPE line before parsing — we don't need DTD validation,
// and we don't want the parser trying to do anything with the external
// SYSTEM identifier.
function stripDoctype(xml) {
  return xml.replace(/<!DOCTYPE[^>]*>/i, '');
}

function buildCxmlEnvelope(bodyXml) {
  const payloadId = `${Date.now()}.${Math.floor(Math.random() * 1e6)}@npm.porky.com`;
  const timestamp = new Date().toISOString();
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!DOCTYPE cXML SYSTEM "http://xml.cxml.org/schemas/cXML/1.2.040/cXML.dtd">\n` +
    `<cXML payloadID="${payloadId}" timestamp="${timestamp}">\n${bodyXml}\n</cXML>\n`
  );
}

function buildStatusOnlyResponse(code, text) {
  return buildCxmlEnvelope(
    `<Response>\n  <Status code="${code}" text="${escapeXml(text)}"/>\n</Response>`
  );
}

function buildPunchOutSetupResponse(startPageUrl) {
  return buildCxmlEnvelope(
    `<Response>\n` +
      `  <Status code="200" text="success"/>\n` +
      `  <PunchOutSetupResponse>\n` +
      `    <StartPage>\n` +
      `      <URL>${escapeXml(startPageUrl)}</URL>\n` +
      `    </StartPage>\n` +
      `  </PunchOutSetupResponse>\n` +
      `</Response>`
  );
}

function getExtrinsic(extrinsics, name) {
  if (!extrinsics) return undefined;
  const list = Array.isArray(extrinsics) ? extrinsics : [extrinsics];
  const match = list.find((e) => e && e['@_name'] === name);
  if (!match) return undefined;
  return typeof match === 'object' ? match['#text'] : match;
}

function sendXml(res, status, xml) {
  res.status(status).type('text/xml').send(xml);
}

// ---------------------------------------------------------------------------
// cXML PunchOutSetupRequest endpoint
// ---------------------------------------------------------------------------
app.post(['/cxml_server', '/cxml_server/'], (req, res) => {
  const rawXml = req.body;

  if (!rawXml || typeof rawXml !== 'string' || !rawXml.trim()) {
    console.warn('[cXML] Rejected: empty request body');
    return sendXml(res, 400, buildStatusOnlyResponse(400, 'Empty or invalid request body'));
  }

  let parsed;
  try {
    parsed = xmlParser.parse(stripDoctype(rawXml));
  } catch (err) {
    console.error('[cXML] Failed to parse incoming document:', err.message);
    return sendXml(res, 400, buildStatusOnlyResponse(400, 'Malformed XML'));
  }

  const cxml = parsed.cXML;
  if (!cxml) {
    console.warn('[cXML] Rejected: no <cXML> root element found');
    return sendXml(res, 400, buildStatusOnlyResponse(400, 'Not a valid cXML document'));
  }

  // --- Log + lightly sanity-check the credentials -------------------------
  const fromIdentity = cxml?.Header?.From?.Credential?.Identity;
  const toIdentity = cxml?.Header?.To?.Credential?.Identity;
  const senderCredential = cxml?.Header?.Sender?.Credential;
  const senderIdentity = senderCredential?.Identity;
  const senderSecret = senderCredential?.SharedSecret;

  console.log(
    `[cXML] Inbound PunchOutSetupRequest — From: ${fromIdentity}, To: ${toIdentity}, Sender: ${senderIdentity}`
  );

  if (toIdentity && SUPPLIER_IDENTITY.networkId && toIdentity !== SUPPLIER_IDENTITY.networkId) {
    console.warn(
      `[cXML] Note: request addressed To "${toIdentity}", expected "${SUPPLIER_IDENTITY.networkId}" ` +
        `(${SUPPLIER_IDENTITY.name}). Continuing anyway — update SUPPLIER_IDENTITY if this is unexpected.`
    );
  }

  const expectedSecret = KNOWN_BUYER_SECRETS[senderIdentity];
  if (expectedSecret && senderSecret !== expectedSecret) {
    console.warn(`[cXML] Rejected: shared-secret mismatch for sender "${senderIdentity}"`);
    return sendXml(res, 401, buildStatusOnlyResponse(401, 'Unauthorized: invalid credentials'));
  }

  // --- Pull out the bits we actually need -----------------------------------
  const request = cxml.Request;
  const punchOutRequest = request?.PunchOutSetupRequest;

  if (!punchOutRequest) {
    console.warn('[cXML] Rejected: no PunchOutSetupRequest found in Request element');
    return sendXml(res, 400, buildStatusOnlyResponse(400, 'Expected a PunchOutSetupRequest'));
  }

  const buyerCookie = punchOutRequest.BuyerCookie;
  const userEmail = getExtrinsic(punchOutRequest.Extrinsic, 'UserEmail');

  console.log(`[cXML] BuyerCookie: ${buyerCookie} | UserEmail: ${userEmail}`);

  if (!userEmail) {
    console.warn('[cXML] Rejected: missing Extrinsic[name=UserEmail]');
    return sendXml(
      res,
      400,
      buildStatusOnlyResponse(400, 'Missing required Extrinsic[name="UserEmail"]')
    );
  }

  const startPageUrl = `${START_PAGE_BASE_URL}?useremail=${encodeURIComponent(userEmail)}`;

  console.log(`[cXML] Success — StartPage: ${startPageUrl}`);
  return sendXml(res, 200, buildPunchOutSetupResponse(startPageUrl));
});

// ---------------------------------------------------------------------------
// Placeholder landing page for the StartPage URL itself (GET). This is NOT
// part of the cXML protocol — it's just so the URL returned above resolves
// to something visible. Swap this out for your real shopping/catalog UI.
// ---------------------------------------------------------------------------
app.get(['/cxml_server', '/cxml_server/'], (req, res) => {
  const { useremail } = req.query;
  res.type('html').send(`<!doctype html>
<html>
  <head><title>${escapeXml(SUPPLIER_IDENTITY.name)} PunchOut</title></head>
  <body style="font-family: sans-serif; padding: 2rem;">
    <h2>${escapeXml(SUPPLIER_IDENTITY.name)} — PunchOut Session</h2>
    <p>Welcome${useremail ? `, ${escapeXml(useremail)}` : ''}.</p>
    <p>This is a placeholder Start Page — hook up your real catalog/shopping UI here.</p>
  </body>
</html>`);
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => {
  console.log(`cXML PunchOut server listening on port ${PORT}`);
  console.log(`Supplier identity: ${SUPPLIER_IDENTITY.networkId} (${SUPPLIER_IDENTITY.name})`);
  console.log(`StartPage base URL: ${START_PAGE_BASE_URL}`);
});

module.exports = app;