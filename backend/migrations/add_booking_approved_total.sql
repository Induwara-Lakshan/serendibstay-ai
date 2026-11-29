ALTER TABLE bookings
ADD COLUMN IF NOT EXISTS approved_total_lkr NUMERIC(12, 2)
CHECK (approved_total_lkr > 0);
