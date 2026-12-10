-- ============================================================================
-- One-time rename: drug group "NSED (ยาแก้ปวดแก้อักเสบ)" -> "NSAIDs (ยาแก้ปวดแก้อักเสบ)"
-- Updates the group itself and every place that stores the name as text:
--   drug_groups.name, medication_templates.med_group, profiles.allowed_categories
-- The activity-log trigger is paused during the rename so it doesn't record
-- these as edits by the labels' last editors. Safe to run again (no-op).
-- ============================================================================
BEGIN;

ALTER TABLE public.medication_templates DISABLE TRIGGER medication_templates_activity_log;

UPDATE public.drug_groups
SET name = 'NSAIDs (ยาแก้ปวดแก้อักเสบ)'
WHERE name = 'NSED (ยาแก้ปวดแก้อักเสบ)';

UPDATE public.medication_templates
SET med_group = 'NSAIDs (ยาแก้ปวดแก้อักเสบ)'
WHERE med_group = 'NSED (ยาแก้ปวดแก้อักเสบ)';

UPDATE public.profiles
SET allowed_categories = array_replace(allowed_categories, 'NSED (ยาแก้ปวดแก้อักเสบ)', 'NSAIDs (ยาแก้ปวดแก้อักเสบ)')
WHERE 'NSED (ยาแก้ปวดแก้อักเสบ)' = ANY (allowed_categories);

ALTER TABLE public.medication_templates ENABLE TRIGGER medication_templates_activity_log;

COMMIT;

SELECT
  (SELECT string_agg(name, ', ' ORDER BY id) FROM public.drug_groups) AS drug_groups,
  (SELECT count(*) FROM public.medication_templates WHERE med_group LIKE 'NSAIDs%') AS labels_now_nsaids,
  (SELECT count(*) FROM public.medication_templates WHERE med_group LIKE 'NSED%') AS labels_still_nsed;
