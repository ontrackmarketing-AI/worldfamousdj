ALTER TABLE media_objects DROP CONSTRAINT media_objects_kind_check;

ALTER TABLE media_objects ADD CONSTRAINT media_objects_kind_check CHECK (kind IN (
  'master', 'stem', 'slice', 'project', 'premaster', 'master_club', 'master_stream',
  'stems_export', 'video', 'broll', 'screenshot', 'dataset', 'reference', 'backup',
  'qa_report', 'audio_critic'
));

GRANT UPDATE (duration_ms) ON TABLE generations TO wfdj_music;
