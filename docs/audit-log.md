# Audit log

Every change that an admin or a participant makes to the state of an event is stored in the `AuditLog` table and exposed per event at `GET /api/v3/events/:eventId/audit-logs` (requires `MANAGE_ALL`).

Out of scope: auth and session actions, account level admin changes, automatic emails, QR signing key generation (created lazily by the system on first use) and event deletion (the log is deleted together with its event).

## Recording a change

Services record changes explicitly with `AuditLogService.record(tx, entry)` inside the same transaction as the write, so the log row commits or rolls back with the action. There is no Prisma extension or event emitter on purpose: the actor and the display snapshots are only known at the call site.

- Import `AuditLogModule` in the feature module and inject `AuditLogService`.
- Admin routes take the actor with `@CurrentAuditActor()` and pass it down to the service. Participant actions use `participantActor(...)` from `audit-actor.ts`. Background work uses `SYSTEM_ACTOR`.
- Action codes and entity types live in `audit-log.constants.ts`. Add new codes there.
- Every new mutation needs a test in its `*.int.spec.ts` that asserts the log row (action, actor, entity, changes).

## Shape of an entry

An entry stores snapshots, so it stays readable after the entity is renamed or deleted:

- `actorType`, `actorUuid`, `actorName`
- `entityType`, `entityUuid`, `entityLabel`
- `changes`: a list of typed changes the frontend can render without extra lookups
- `correlationId`: shared by all entries of one bulk operation (import, bulk update, reorder)

Change kinds:

| kind      | fields                                                     | used for                                         |
| --------- | ---------------------------------------------------------- | ------------------------------------------------ |
| `value`   | `from`, `to`                                               | scalar fields and scalar attribute values        |
| `list`    | `added`, `removed`                                         | multi value fields (multiSelect, permissions...) |
| `blocks`  | `added`, `removed`                                         | block attribute values, as `{uuid, name}`        |
| `file`    | `from`, `to` as `{name}` (`null` when the file is unknown) | file and drawing values, never the storage key   |
| `changed` | none                                                       | large fields whose value is not stored (content) |

Participant attribute changes also carry `attribute: {uuid, name, type}`.

## Reading the log (API)

`GET /api/v3/events/:eventId/audit-logs`, requires `MANAGE_ALL` on the event. Responses: 200, 400 (invalid query), 401, 403, 404 (unknown event).

Query:

| param                     | notes                                                            |
| ------------------------- | ---------------------------------------------------------------- |
| `page`, `take`            | default 1 and 10, `take` max 100                                 |
| `sort`                    | only `createdAt`, e.g. `createdAt:asc`. Default newest first     |
| `actorType`               | `ADMIN`, `PARTICIPANT`, `SYSTEM`                                 |
| `actorUuid`, `entityUuid` | UUID                                                             |
| `action`                  | action codes, comma separated or repeated. Empty means no filter |
| `entityType`              | entity type code                                                 |
| `from`, `to`              | ISO dates, inclusive                                             |

Response is `{ data, meta }` (standard pagination meta). Each entry:

```json
{
  "uuid": "...",
  "createdAt": "2026-11-27T15:42:01.000Z",
  "action": "participant.updated",
  "actor": { "type": "ADMIN", "uuid": "...", "name": "Jan Kowalski" },
  "entity": {
    "type": "participant",
    "uuid": "...",
    "label": "jan@example.com"
  },
  "changes": [],
  "correlationId": null
}
```

- `actor.uuid`, `actor.name`, `entity.uuid`, `entity.label` and `correlationId` can be `null`. `changes` can be empty.
- Attribute value changes carry `attribute: {uuid, name, type}`. Show `attribute.name` as the label, otherwise `field`.
- `list` items are not always plain values: form attributes are `{attributeUuid, name, order, isRequired}`, ticket shown attributes and email template attachments `{uuid, name}`, event links `{type, url, label}`.
- Summary entries (`participants.imported`, `participants.exported`, `emails.queued_manually`) are `value` changes with `from: null` on the fields `imported`, `skipped`, `participants`, `format`, `includeConsent`, `recipients`.

Action codes: `event.created|updated`, `participant.registered|created|imported|updated|deleted`, `participants.imported|exported`, `attribute.created|updated|deleted`, `block.created|updated|deleted`, `form.created|updated|deleted`, `email_template.created|updated|deleted`, `emails.queued_manually`, `organizer.added|permissions_changed|removed`, `ticket.configured|updated|deleted|checked_in`.

Entity types: `event`, `participant`, `attribute`, `block`, `form`, `email_template`, `organizer`, `ticket`.

Known limitation: participant emails and values stay in the log after the participant is deleted.

## What gets logged

Build the `changes` list from an explicit allowlist of fields per entity (see `AUDITED_*_FIELDS` in the services). Never log passwords, tokens, IPs or storage keys. A new column is not logged until it is added to the allowlist.
