-- FORCE CLOSURE (FORECLOSURE) TRACKING TABLE SETUP
-- RUN THIS IN YOUR SUPABASE SQL EDITOR

CREATE TABLE IF NOT EXISTS public.loan_foreclosures (
  id BIGSERIAL PRIMARY KEY,
  loan_id BIGINT NOT NULL UNIQUE REFERENCES public.loans(id) ON DELETE CASCADE,
  member_id BIGINT,
  member_no TEXT,
  member_name TEXT NOT NULL,
  center_id BIGINT,
  center_name TEXT,
  amount_sanctioned NUMERIC DEFAULT 0,
  scheme_name TEXT,
  is_saving_plan BOOLEAN DEFAULT FALSE,
  total_weeks INTEGER DEFAULT 0,
  paid_weeks_before INTEGER DEFAULT 0,
  foreclosed_weeks_count INTEGER DEFAULT 0,
  foreclosed_week_numbers JSONB DEFAULT '[]'::jsonb,
  remaining_emi_gross NUMERIC NOT NULL DEFAULT 0,
  excluded_saving_amount NUMERIC NOT NULL DEFAULT 0,
  late_penalty_amount NUMERIC NOT NULL DEFAULT 0,
  gross_settlement_amount NUMERIC NOT NULL DEFAULT 0,
  waiver_percentage NUMERIC NOT NULL DEFAULT 0,
  waiver_amount NUMERIC NOT NULL DEFAULT 0,
  net_settlement_paid NUMERIC NOT NULL DEFAULT 0,
  existing_saving_balance NUMERIC NOT NULL DEFAULT 0,
  payment_mode TEXT DEFAULT 'Cash',
  remarks TEXT,
  foreclosed_by_staff_id TEXT,
  foreclosed_by_name TEXT,
  foreclosed_at TIMESTAMPTZ DEFAULT NOW(),
  manager_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
  verified_by TEXT,
  verified_by_name TEXT,
  verified_at TIMESTAMPTZ,
  manager_remarks TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for fast lookup & filtering
CREATE INDEX IF NOT EXISTS idx_loan_foreclosures_loan_id ON public.loan_foreclosures USING btree (loan_id);
CREATE INDEX IF NOT EXISTS idx_loan_foreclosures_member_id ON public.loan_foreclosures USING btree (member_id);
CREATE INDEX IF NOT EXISTS idx_loan_foreclosures_center_id ON public.loan_foreclosures USING btree (center_id);
CREATE INDEX IF NOT EXISTS idx_loan_foreclosures_manager_status ON public.loan_foreclosures USING btree (manager_status);
CREATE INDEX IF NOT EXISTS idx_loan_foreclosures_foreclosed_at ON public.loan_foreclosures USING btree (foreclosed_at DESC);

-- Grant permissions so Supabase API / service_role can read & write loan_foreclosures
GRANT ALL ON TABLE public.loan_foreclosures TO postgres, anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.loan_foreclosures_id_seq TO postgres, anon, authenticated, service_role;
ALTER TABLE public.loan_foreclosures DISABLE ROW LEVEL SECURITY;
