-- The CV document (parse once, store, edit): see worker/src/cv/doc.ts.
-- facts.doc_json:     the structured CV the app shows, edits and prints.
-- facts.source_text:  the CV text as uploaded (honesty corpus for AI edits).
-- facts.parse_report: completeness check of the one parse (lines the parser
--                     could not place are listed for the user to review).
-- drafts.doc_json:    the tailored draft as a document (html stays for old rows).
ALTER TABLE facts ADD COLUMN doc_json TEXT;
ALTER TABLE facts ADD COLUMN source_text TEXT;
ALTER TABLE facts ADD COLUMN parse_report TEXT;
ALTER TABLE drafts ADD COLUMN doc_json TEXT;
