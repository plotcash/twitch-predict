-- Blockhash of the verified transaction, so reconcile can tell when a confirmed one can no longer land (#135).
-- Additive and nullable: the previous code neither reads nor writes it. Also applied to the sponsor database by initializeManagedIntents.
-- Only when missing: ADD COLUMN IF NOT EXISTS takes an AccessExclusiveLock even if the column exists, and every restart runs this.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='plot_managed_intents' AND column_name='recent_blockhash') THEN
    ALTER TABLE plot_managed_intents ADD COLUMN recent_blockhash text;
  END IF;
END $$;
