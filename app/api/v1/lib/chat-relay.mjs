// =============================================================================
// chat-relay.mjs — single fan-out point for chat WS events (S6A Phase 2).
// -----------------------------------------------------------------------------
// REST handlers under /chat/* call `publishChatEvent(req.io, type, payload)`
// after the DB INSERT + recordAudit so connected socket.io clients receive
// real-time updates. The shape mirrors the EventEnvelope<T> contract documented
// in mvp/.mempalace/rwr/crm-plan-chat.md section 8 (schema_version === 1).
//
// In-process single-replica only — no Redis adapter, no outbox publish. The
// later sprint that adds horizontal scaling will swap this helper for a
// pub/sub variant; consumers only call publishChatEvent so the swap is
// transparent.
//
// Idempotent: if `io` is null (unit tests, missing attach, dev tooling) the
// helper silently no-ops. We never throw from this module — chat send must
// not fail because the relay is down.
// =============================================================================

import { randomUUID } from 'node:crypto';

const SCHEMA_VERSION = 1;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The rooms an event goes to. Pure. chat.conversation.created goes to the tenant bus
// (chat administrators, chat/socket.mjs tenantRooms) and to the own room
// (chat:user:<id>, chat/socket.mjs userRoom) of each person named in `userIds`: the
// caller passes the new conversation's members, so they hear of it live. Per-message
// events go to the conversation room only. Anything that is not an id is left out.
export function roomsFor(tenantId, conversationId, type, userIds = []) {
  if (!tenantId) return [];
  if (type === 'chat.conversation.created') {
    const people = (Array.isArray(userIds) ? userIds : []).filter((id) => UUID_RE.test(String(id ?? '')));
    return [`chat:tenant:${tenantId}`, ...new Set(people.map((id) => `chat:user:${String(id).toLowerCase()}`))];
  }
  if (!conversationId) return [];
  return [`chat:${tenantId}:${conversationId}`];
}

/**
 * Publish a chat event envelope to the connected socket.io fanout.
 *
 * @param {import('socket.io').Server | null | undefined} io
 *   The socket.io server instance (set on req.io by the middleware in
 *   api/server.mjs). May be null/undefined when running outside the HTTP
 *   server (unit tests, scripts) — call is a no-op in that case.
 * @param {string} type
 *   Event type string (e.g. 'chat.message.sent'). Must match the union in
 *   packages/shared-types/src/events/chat.ts.
 * @param {object} payload
 *   Event-specific payload. Must contain `tenant_id` and (for room-scoped
 *   events) `conversation_id` so we can route to the correct room.
 * @param {{ userIds?: string[] }} [to]
 *   For chat.conversation.created: the people (members the caller has checked
 *   belong to this tenant) whose own rooms also get it.
 */
export function publishChatEvent(io, type, payload, { userIds = [] } = {}) {
  try {
    if (!io || typeof io.to !== 'function') return;
    if (!type || typeof payload !== 'object' || payload == null) return;
    const tenantId = payload.tenant_id ?? null;
    const conversationId = payload.conversation_id ?? null;
    const rooms = roomsFor(tenantId, conversationId, type, userIds);
    if (!rooms.length) return;
    const envelope = {
      event_id:       randomUUID(),
      type,
      schema_version: SCHEMA_VERSION,
      tenant_id:      tenantId,
      occurred_at:    new Date().toISOString(),
      payload,
    };
    // One emit to every room: a socket in several of them gets it once.
    io.to(rooms).emit(type, envelope);
  } catch (err) {
    // Never let WS relay failure bubble into REST.
    // eslint-disable-next-line no-console
    console.error('[chat-relay] publish_failed:', err?.message ?? err);
  }
}
