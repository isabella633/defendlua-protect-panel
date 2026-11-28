# Architecture rules

- Keep the VM compiler in `supabase/functions/_shared/vmObfuscator` with frontend re-exports so server delivery and compatibility tests use identical code.
- Script delivery must compile original source to VM instructions before either Roblox or CLI encryption; compilation failure returns a non-source denial with HTTP 200, because client loadstring hooks can bypass C-closure checks.
