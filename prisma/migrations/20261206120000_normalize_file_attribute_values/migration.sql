-- Store bare storage keys in file attribute values instead of full URLs
UPDATE "ParticipantsAttributes" AS pa
SET "value" = to_jsonb(
  regexp_replace(
    regexp_replace(pa."value" #>> '{}', '\?.*$', ''),
    '^.*/',
    ''
  )
)
FROM "Attributes" AS a
WHERE a."uuid" = pa."attributeUuid"
  AND a."type" IN ('file', 'drawing')
  AND jsonb_typeof(pa."value") = 'string'
  AND pa."value" #>> '{}' ~ '^https?://';
