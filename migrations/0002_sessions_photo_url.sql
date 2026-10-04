-- Profile photo URL from the IdP; NULL when the user has none.
ALTER TABLE sessions ADD COLUMN photo_url text;
