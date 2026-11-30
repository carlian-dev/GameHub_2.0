# SSL/TLS Remediation Plan

## Goal

Deploy GameHub_2.0 behind publicly trusted HTTPS and obtain an SSL Labs grade of
A or higher for every public endpoint. A pass requires a complete SSL Labs
report with a trusted certificate chain, no certificate/name mismatch, TLS 1.2
and 1.3 support, no known weak protocol or cipher, and no SSL Labs warning that
is inconsistent with A/A+.

The existing `npm run verify:ssl -- --url=https://example.com` check is the
final automated gate. It reports `NOT PASSED` for `http://`, localhost,
incomplete scans, grades below A-, untrusted results, or API failures.

## Current state

- The backend currently listens directly on HTTP using `app.listen()` in
  `server/src/server.js`.
- The frontend uses `http://localhost:8000` in `Frontend/js/config.js`.
- CORS, invitations, password resets, and cookies use the HTTP development
  values in `server/.env` and `server/.env.example`.
- SSL Labs cannot assess the current localhost endpoint. A screenshot or the
  presence of a secure cookie setting alone is not proof of public TLS.

## Recommended architecture

Use one public HTTPS origin for the application and terminate TLS at a reverse
proxy or managed platform:

- Frontend: `https://gamehub.example.com`
- Backend/API: `https://api.gamehub.example.com`
- Node backend: remain private on loopback or an internal port, for example
  `127.0.0.1:8000`
- Reverse proxy: Nginx, Caddy, or an equivalent managed load balancer
- Certificate: Let's Encrypt or a managed provider with automatic renewal

This repository has no DNS or production infrastructure files, so deployment
details must be selected before implementation. Caddy is the lowest-risk option
for a small VPS because it normally automates certificate issuance, renewal,
HTTP-to-HTTPS redirects, and modern TLS defaults.

## Implementation phases

### 1. Register and deploy public hostnames

1. Choose the frontend and API hostnames.
2. Provision public DNS A/AAAA records for the reverse proxy or hosting service.
3. Confirm both hostnames resolve publicly and that port 443 is reachable.
4. Keep the Node listener bound to loopback or private networking.

### 2. Terminate TLS at the proxy

1. Configure a certificate for both public hostnames or a wildcard certificate.
2. Enable ACME renewal and alerting for failed renewals.
3. Redirect every HTTP request to HTTPS with HTTP 301.
4. Reject TLS 1.0 and TLS 1.1.
5. Prefer TLS 1.3 and TLS 1.2.
6. Disable known weak ciphers and leave modern proxy defaults unless explicit
   cipher policy is required.
7. Forward `X-Forwarded-For` and `X-Forwarded-Proto` from the trusted proxy only.

### 3. Update application origins

1. Set `FRONTEND_URL=https://gamehub.example.com`.
2. Set `NODE_ENV=production`.
3. Set `TRUST_PROXY` to the actual trusted proxy hop count.
4. Set `Frontend/js/config.js` to `https://api.gamehub.example.com`.
5. Replace all generated invitation, password-reset, and test URLs that use
   localhost before production deployment.
6. Keep localhost values only in a separate development `.env` and frontend
   configuration path.

Do not use `FRONTEND_URL=*` or add HTTPS localhost origins to production CORS.

### 4. Harden browser transport

1. Ensure the production auth cookie is set as `Secure`, `HttpOnly`, and `Lax`
   or a more restrictive value required by the application.
2. Add HSTS after HTTPS and redirects are stable, starting with a short
   `max-age` and then raising it to at least 6-12 months.
3. Include `includeSubDomains` only after every subdomain is HTTPS-ready.
4. Consider `preload` only after the HSTS policy is stable and intentionally
   covers the entire domain.
5. Add a redirect and test path for mixed-content resources.

### 5. Verify certificate and protocol behavior

1. Run SSL Labs first against the frontend hostname.
2. Run SSL Labs second against the API hostname.
3. Run a certificate inspection for both hostnames.
4. Confirm the browser no longer shows mixed-content or certificate warnings.
5. Confirm HTTP-to-HTTPS redirects and that the Node port is unreachable
   publicly.

### 6. Automate the pass/fail gate

1. Keep the `verify:ssl` script as a public-host-only check.
2. If CI is introduced, run it only against a deployed staging or production
   URL; never run SSL Labs against localhost or a secret/private host.
3. Require both public hostnames to pass before deployment promotion.
4. Save the timestamp, host, grades, and endpoint IPs as deployment evidence.
5. Do not store SSL Labs API keys or secrets in source files; none are required
   for public scans.

## Acceptance criteria

- Both frontend and API DNS names use publicly trusted certificates.
- The certificate is valid for the exact hostname and includes a valid chain.
- HTTP redirects to HTTPS.
- TLS 1.0 and 1.1 are disabled.
- TLS 1.2 and 1.3 are accepted.
- Known weak/null/export/RC4/3DES ciphers are absent.
- SSL Labs returns grade A or A+ for every endpoint/IP.
- The SSL Labs report has no authentication, chain, protocol, or cipher warning.
- `npm run verify:ssl -- --url=https://frontend-host` exits 0.
- `npm run verify:ssl -- --url=https://api-host` exits 0.
- The public Node HTTP port is not directly reachable.

## Verification commands

```powershell
npm run verify:ssl -- --url=https://gamehub.example.com
npm run verify:ssl -- --url=https://api.gamehub.example.com
```

Certificate inspection examples:

```powershell
openssl s_client -connect gamehub.example.com:443 -servername gamehub.example.com
openssl s_client -connect api.gamehub.example.com:443 -servername api.gamehub.example.com
```

## Rollback

Keep the previous proxy configuration and certificate until the HTTPS deployment
is verified. Roll back at the reverse-proxy/DNS layer if HTTPS causes an outage;
do not remove certificate validation or weaken TLS to recover an application
path.
