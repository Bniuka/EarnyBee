-- Allow 'payhere' (Sri Lanka payment gateway) in public.payment_events.provider
ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_events_provider_check;

ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_events_provider_check
  CHECK (provider IN ('paddle', 'lemonsqueezy', 'payhere'));
