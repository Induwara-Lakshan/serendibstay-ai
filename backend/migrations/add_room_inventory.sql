ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS room_type_id integer REFERENCES hotel_room_types(id),
    ADD COLUMN IF NOT EXISTS room_quantity integer,
    ADD COLUMN IF NOT EXISTS adults integer,
    ADD COLUMN IF NOT EXISTS children integer,
    ADD COLUMN IF NOT EXISTS quoted_total_lkr numeric(12, 2),
    ADD COLUMN IF NOT EXISTS room_name varchar(100),
    ADD COLUMN IF NOT EXISTS room_air_conditioned boolean,
    ADD COLUMN IF NOT EXISTS room_beds varchar(150),
    ADD COLUMN IF NOT EXISTS cancellation_policy varchar(1000),
    ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS ix_bookings_room_type_id ON bookings(room_type_id);
