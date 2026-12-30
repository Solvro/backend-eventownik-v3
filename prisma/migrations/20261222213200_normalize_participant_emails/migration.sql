UPDATE "Participants"
SET "email" = lower(regexp_replace(normalize("email", NFKC), '^\s+|\s+$', '', 'g'))
WHERE "email" <> lower(regexp_replace(normalize("email", NFKC), '^\s+|\s+$', '', 'g'));
