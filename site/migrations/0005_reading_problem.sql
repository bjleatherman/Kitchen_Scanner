-- Why the last try to read a photo failed, in words for a person. Null while it is being read.
ALTER TABLE photo_readings ADD COLUMN problem TEXT;
