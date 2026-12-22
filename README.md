# SKIMS ATF Follow-up Portal — Vercel + Supabase

This package keeps the existing portal UI and moves patient and follow-up records from browser `localStorage` to Supabase Postgres. Staff sign-in uses Supabase Auth; the staff role is read from `public.profiles`.

## 1. Create Supabase project

1. Create a new project at https://supabase.com/dashboard.
2. Open **Project Settings → API** (or **Connect**) and copy the Project URL and publishable/anon key.
3. Open **SQL Editor**, paste `supabase/schema.sql`, and run it.
4. In **Authentication → Providers → Email**, keep Email enabled. Turn off public sign-ups (the app is invite-only).
5. In **Authentication → Users**, invite staff accounts using their real work email addresses. Do not use shared passwords.
6. For each invited user, copy the user's UUID from Authentication → Users and run this SQL, changing the UUID, role and display name:

```sql
insert into public.profiles (id, role, display_name)
values ('AUTH_USER_UUID_HERE', 'admin', 'Portal Admin');
```

Use role `nurse` for nurses. Never put a Supabase service-role key in this frontend app.

## 2. Configure locally

```bash
npm install
cp .env.example .env.local
```

Edit `.env.local`:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY
```

Then:

```bash
npm run dev
```

## 3. Deploy to Vercel

1. Push this folder to a **private** GitHub repository.
2. In https://vercel.com/new import that repository.
3. Framework preset: **Vite**. Build command: `npm run build`. Output directory: `dist`.
4. Add the same two environment variables under **Project → Settings → Environment Variables** (Production, Preview, Development).
5. Deploy. Redeploy after changing environment variables.

## 4. Security and operational checks before real patient data

- Keep the GitHub repository private and restrict Vercel project access.
- Never expose a service-role key in Vercel frontend environment variables; only the publishable/anon key belongs here.
- Keep the Supabase project private to authorized staff; verify the RLS policies in `supabase/schema.sql`.
- Invite staff individually; public sign-up must remain disabled.
- Configure MFA for staff where possible, use strong individual passwords, and review Supabase Auth/session settings.
- Set up backups and test restore before production.
- Confirm applicable Indian health-data, institutional, and hospital privacy/security requirements with the institution's IT/security team.
- Test patient creation/import, follow-up add/edit/complete/delete, nurse/admin permissions, and logout with test data first.

## Notes

- This is a deployment-ready integration scaffold, not a deployed service. It cannot create or deploy projects inside your Supabase or Vercel accounts without your account-side actions.
- Existing browser-local data is not automatically migrated. This version starts with the clean patient directory from the supplied portal.
- The current schema permits Admin and Nurse to register and import patients and create, edit, complete and delete follow-ups. Confirm these permissions with the hospital administrator before production. Patient update and deletion are Admin-only in the schema. Staff select Admin or Nurse and enter only their password. The app maps each role to the existing registered staff email internally. The optional VITE_ADMIN_EMAIL and VITE_NURSE_EMAIL variables can override the original mapping. These are frontend values, not secret credentials. This setup has one configured account per role; for individual staff audit trails, use separate account selection or a server-side authentication flow.

## Updating an existing deployment safely

This corrected source package does not include patient records, credentials or a database backup. Keep the existing production Supabase project and Vercel environment variables; do not create a new database or rerun the schema simply to install this frontend update. Back up the database before any separately planned migration.

1. Copy the revised source files into a branch of the existing SKIMS repository.
2. Run `npm ci`, `npm test`, and `npm run build`.
3. Preview the branch on Vercel, preferably against a dedicated test database. Set VITE_ADMIN_EMAIL and VITE_NURSE_EMAIL if the existing role accounts differ, and test each role with its own password.
4. Verify both roles, patient search, follow-up create/edit/complete/delete, medicine totals and logout with synthetic data before deploying to production.

The regression test uses a mock database, not the live Supabase project. The source correction retains the original database schema and role permissions.
