# QR codes

`src/qr/` issues and verifies signed participant codes. It is shared by the mobile app endpoints and the ticket scanner. The backend never renders images, clients draw the QR from the returned text.

These codes are separate from `Participant.ticketToken`, which is a random secret looked up in the database.

## Format

```
base64url(JSON) + "." + base64url(signature)
```

```ts
type QrPayload = {
  v: 1;
  participantUuid: string;
  eventUuid: string;
  iat: number; // unix seconds
  exp: number; // unix seconds, event endDate + 7 days
};
```

- Base64url has no padding. Only the canonical encoding is accepted.
- The signature is Ed25519 over the ASCII bytes of the first segment (the base64url text before the dot, as in JWT), not over the decoded JSON.
- The public key is the raw 32-byte Ed25519 key as base64url (43 characters, the same as `x` in a JWK).
- A code is expired when `now >= exp`.
- A code is about 290 characters. Codes longer than 512 are rejected.

The payload is signed, not encrypted: anyone can read it. The field set is fixed on purpose. Mobile clients verify it offline, so any change needs a new `v` and a deliberate decision.

## Usage

Import `QrModule` and inject `QrService`:

| Method                    | Result                                                        |
| ------------------------- | ------------------------------------------------------------- |
| `issue(participantUuid)`  | `{ qr, expiresAt }`, 404 for an unknown participant           |
| `getPublicKey(eventUuid)` | Public key for offline verification, 404 for an unknown event |
| `verify(eventUuid, code)` | `{ valid: true, payload }` or `{ valid: false, reason }`      |

`reason` is `INVALID` (forged, changed, malformed or from another event) or `EXPIRED`.

- Pass the `eventUuid` from the URL to `verify`, never the one from the code.
- Limit the DTO field with `QR_CODE_MAX_LENGTH`.
- A code always contains a dot and a `ticketToken` never does, so an endpoint that accepts both can tell them apart.
- `QrService` does not check permissions. The calling endpoint must.
- A valid code does not mean the participant still exists. Look them up before returning any data.

## Keys

Each event has its own key pair in `EventsQrKeys`, created on the first `issue` or `getPublicKey`. `verify` never creates one.

Private keys are encrypted with AES-256-GCM using `QR_KEY_ENCRYPTION_KEY` (32 bytes as hex, `openssl rand -hex 32`). The app does not start without it.

- Use a different key in every environment, and back it up separately from the database.
- If it is lost or changed, already issued codes still verify, but events that already have a key pair cannot issue new codes. Rotation is not implemented.

## Limits

- Changing `endDate` does not change `exp` in codes that were already issued.
- There is no revocation list.
