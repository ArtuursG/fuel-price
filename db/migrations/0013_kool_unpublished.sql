-- KOOL vairs nepublice degvielas cenas: no 2026-12-16 www.kool.lv/degviela/
-- atbild 404, un majaslapa cenas vairs nerada. Kolektors KOOL vairs neprasa
-- (collector/src/collector/sources/fuel/__init__.py); lapa avotu rada ka
-- "cenas nepublice", tapat ka Neste. Jau savaktas cenas paliek ar savu ista
-- vecumu.
UPDATE sources SET status = 'unpublished' WHERE id = 'kool-fuel-web';
