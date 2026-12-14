-- alexa_aliases: spoken nicknames per monitored shop, used by the Alexa skill
-- to find a shop by the name Harshit says ("Ramesh wali", "mandir wali").
-- Existing rows get an empty list, so nothing else changes.

-- AlterTable
ALTER TABLE "monitor_config" ADD COLUMN "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[];
