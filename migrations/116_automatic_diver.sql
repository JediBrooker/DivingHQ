-- A request records intent, including during email verification. Only
-- eligible accounts can convert that intent into a role. NULL processes
-- the existing queue at upgrade. The live path always supplies one user.
BEGIN;
CREATE OR REPLACE FUNCTION public.grant_pending_divers(member_id uuid)
RETURNS SETOF public.role_requests LANGUAGE plpgsql AS $$
DECLARE
    request public.role_requests;
BEGIN
    FOR request IN
        SELECT rr.* FROM public.role_requests rr
        JOIN public.users u ON u.id = rr.user_id AND u.org_id = rr.org_id
        JOIN public.organisations o ON o.id = rr.org_id AND o.status = 'active'
        WHERE rr.requested_role = 'diver' AND rr.status = 'pending'
          AND (member_id IS NULL OR u.id = member_id)
          AND u.org_id <> '00000000-0000-0000-0000-000000000001'
          AND NOT u.is_system_admin AND u.deleted_at IS NULL AND u.suspended_at IS NULL
          AND u.email_verified_at IS NOT NULL AND u.email IS NOT NULL
          AND u.date_of_birth BETWEEN DATE '1900-01-01' AND
              ((now() AT TIME ZONE 'UTC')::date - interval '13 years')::date
          AND NOT EXISTS (SELECT 1 FROM public.junior_profiles j
                          WHERE j.user_id = u.id AND j.status <> 'handed_over')
        ORDER BY u.id FOR UPDATE OF u, rr
    LOOP
        UPDATE public.role_requests SET status = 'approved', reviewed_at = now(), reviewed_by = NULL
          WHERE id = request.id RETURNING * INTO request;
        INSERT INTO public.user_org_roles (user_id, org_id, role)
          VALUES (request.user_id, request.org_id, 'diver') ON CONFLICT DO NOTHING;
        IF FOUND THEN
            INSERT INTO public.role_audit_log (user_id, org_id, role, action, note)
              VALUES (request.user_id, request.org_id, 'diver', 'granted',
                      'Automatic Diver approval for request ' || request.id);
            UPDATE public.users SET claims_version = claims_version + 1 WHERE id = request.user_id;
        END IF;
        RETURN NEXT request;
    END LOOP;
END $$;

SELECT count(*) FROM public.grant_pending_divers(NULL);

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 116, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;
COMMIT;
