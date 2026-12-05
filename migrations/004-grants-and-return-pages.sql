CREATE INDEX return_lines_by_work_and_id ON public.return_line (work_id, id);

-- Share the grant and account rows with revocation transactions. The session lock
-- also blocks deletion, while allowing the normal non-key last-seen update.
CREATE FUNCTION public.lock_orderflow_grant(staff_digest text, staff_id uuid, location_id uuid)
RETURNS TABLE (business_id uuid, roles text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  grant_business uuid;
  grant_roles text[];
BEGIN
  -- The revocation operator takes membership before deleting sessions.
  SELECT s.business_id,m.roles INTO grant_business,grant_roles FROM public.membership m
  JOIN public.site s ON s.id=m.site_id
  WHERE m.person_id=staff_id AND m.site_id=location_id AND m.revoked_at IS NULL
  FOR SHARE OF m,s;

  PERFORM 1 FROM public.staff_session ss JOIN public.person p ON p.id=ss.person_id
  WHERE ss.digest=staff_digest AND ss.person_id=staff_id AND p.disabled_at IS NULL
  AND ss.expires_at>clock_timestamp() AND ss.last_seen_at>clock_timestamp()-interval '30 minutes'
  FOR KEY SHARE OF ss FOR SHARE OF p;

  IF FOUND THEN
    RETURN QUERY SELECT grant_business,grant_roles;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.lock_orderflow_grant(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lock_orderflow_grant(text, uuid, uuid) TO orderflow_app;
