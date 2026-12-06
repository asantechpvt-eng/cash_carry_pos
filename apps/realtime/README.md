# @asantech/realtime

Socket.IO realtime server. Its only job: the moment an order is saved, every screen
that needs to know (KDS stations, live order boards, rider screens) knows — instantly,
with no refresh.

**Delivery rules (Blueprint §5):**

- Order delivery is **acknowledged**: the KDS confirms receipt; if no acknowledgement
  arrives, the till is alerted and the order is re-sent. An order can never silently
  fail to reach the kitchen.
- Clients auto-reconnect; as a safety net, KDS screens also poll every 30 seconds so
  a missed event can never leave an order stranded.
- Events are scoped per tenant + branch — a restaurant only ever receives its own.

**Phase 0 status:** stub. The server is implemented with the KDS work (Phase 3
prep starts in Phase 0 foundation).
