-- scripts/seed.sql — deterministic factory catalog + orders.
--
-- The data lives in factory_reset_catalog()
-- (backend/src/migrations/014_reset_catalog.sql), which POST /api/demo/reset
-- also calls. Run `make infra-migrate` before this file.

SELECT factory_reset_catalog();
