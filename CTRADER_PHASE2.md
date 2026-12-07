# PROTrader Nexus / cTrader account linking

This branch adds a dedicated account-linking page at
`/broker-connections/ctrader`. It does not add an order route, change the MT5
bridge, link live accounts, change Academy accounts, or modify the terminal's
default paper mode.

## Review and demo verification

Run `python -m unittest discover -s tests -p test_ctrader_link_phase2.py -v`.
The tests use TestClient and in-memory broker fixtures. No provider credentials
and no broker connections are required. The preview mode is localhost-only.

Configuration is OFF when `CTRADER_LINK_MODE` is unset. For a local mock, set
`CTRADER_LINK_MODE=mock`, `CTRADER_REDIRECT_URI=http://localhost:8000/api/brokers/ctrader/oauth/callback`,
`CTRADER_LINK_DB_PATH` to a private writable path, and `CTRADER_TOKEN_KEY` to a
dedicated Fernet key. Use a signed-in PROTrader session. Start Uvicorn with
`--no-access-log` and do not expose the mock server publicly.

For real-demo acceptance, only after Spotware approval and explicit credential
and preview authorization, configure a private HTTPS preview and the exact
`/api/brokers/ctrader/oauth/callback` URI in Spotware. The provider mode also
requires `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET`, a private persistent
`CTRADER_LINK_DB_PATH`, a dedicated `CTRADER_TOKEN_KEY`, and
`CTRADER_CALLBACK_LOGS_REDACTED=1`. Set the last flag only after verifying
reverse proxy, app and APM logs do not retain callback queries, OAuth token
request URLs, codes or secrets. The production Nexus hostname is refused.
Do not set real values in Git, shell history, tickets or chat.

The live path is absent. The OAuth request asks only for `accounts`; the broker
response must confirm view-only scope. Only entries explicitly marked demo are
accepted, with account ownership verified by cTrader before selection is saved.
The connection checks sequences through the official protobuf model over TLS
to the demo endpoint. Verify that Spotware correctly echoes `state` and
correlation IDs in the approved application. Missing or mismatched values fail
closed. Do not weaken state verification to make the first handshake work.

The access and refresh tokens are encrypted before writing to an isolated
single-process preview SQLite store. Expired connections require reauthorization
in this slice, not unattended refresh. Disconnect clears local grants and
in-flight OAuth attempts. Users may separately remove consent at cTrader ID.
Production Postgres, background refresh/rotation and provider revocation
handling are follow-on requirements, not implemented or enabled here.

## Pinned provider schema

Files under `ctrader_proto` come from Spotware's MIT-licensed
openapi-proto-messages at a9676f27f40b60569fb8a510aeadedba901b74e9.
Generated using grpcio-tools 1.78.0; the generated intra-package imports are
made relative. Insignificant upstream whitespace is normalized. Runtime protobuf is pinned in requirements.txt. No Twisted SDK
dependency is added to the application.

Official references: https://help.ctrader.com/open-api/account-authentication/
and https://help.ctrader.com/open-api/proxies-endpoints/
