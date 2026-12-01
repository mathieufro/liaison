-- SPDX-License-Identifier: FSL-1.1-ALv2
-- A demo visitor workspace runs on the demo's model alone: it can no longer save
-- a model key of its own (settings/byok.ts), and the credit meter never reads
-- one for it. The keys visitors saved before are dropped here, so no stranger's
-- encrypted key stays on a demo box for nothing.
UPDATE kernel.organizations
   SET settings = settings - 'providerKeys',
       updated_at = now()
 WHERE settings -> 'demo' ->> 'variant' = 'visitor'
   AND settings ? 'providerKeys';
