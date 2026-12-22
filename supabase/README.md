# AutoTO accounts and cloud sync

This folder contains the first Supabase database migration for optional AutoTO accounts.

## What this migration establishes

- A private cloud snapshot for each authenticated Supabase user.
- Row Level Security: a signed-in user can only read or delete their own snapshot.
- No direct client-side insert/update permission on the table.
- An authenticated RPC function that saves with an expected revision.
- A revision conflict returns the current cloud payload instead of silently overwriting it.

The client payload will contain the AutoTO garage data and user-level preferences. Device-only state (for example push notification subscriptions and background-location state) must remain local. The legacy recovery-code backup remains separate until the account migration is verified.

## Setup

1. Create a Supabase project.
2. Open **SQL Editor** in the Supabase dashboard.
3. Run `migrations/202612220001_initial_account_storage.sql`.
4. Copy the project URL and the **publishable** key (or legacy anon key) into the AutoTO public client configuration.
5. Never put the Supabase `service_role` key in browser code, iOS assets, GitHub Pages, or a public repository.

## Important

This is the storage/auth foundation only. Do not enable automatic cloud overwrite until the client has a verified local backup, an explicit first-import choice, and revision-conflict handling. Existing local AutoTO data must remain intact if sign-in or sync fails.
