# Buyer-accessible Stripe Sandbox demo

Ordinary shopping and COD continue against the original public application tables.
An authenticated buyer may explicitly open a separate synthetic catalog/cart.
The original cart is neither copied nor charged. A per-tab preference selects
that workspace; server RPC permissions are always authoritative.

Approved migration SHA-256:
`a5165e9319c062eb351e7afaaff9e1967cd283b871b25223447b961d4fd8c939`.
The migration was installed once on the existing LocalBites project. Do not rerun.
No changes were made to existing application tables or commercial COD functions.

Only private test products can reach the existing test-only Stripe handlers.
Minimum eligibility, inventory locks, idempotency, signed webhooks and own paid
receipt authorization remain enforced by the existing server implementation.
No live activation, completed payment or refund is part of this release.

Rollback before use: rollback-unused.sql refuses removal after enrollment.
After use: preserve history and mode-aware routing. pause-new-activation.sql
blocks additional activation but intentionally preserves existing members and
settlement/reconciliation access; it does not pause their existing checkout access.
Do not blindly restore the previous frontend router after public enrollment.
