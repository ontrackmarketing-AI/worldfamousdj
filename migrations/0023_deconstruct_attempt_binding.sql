-- Replace the rendezvous entry point so a stale worker cannot borrow a later attempt.
DROP FUNCTION public.request_deconstruct_transfer(uuid,text,uuid,text);
CREATE FUNCTION public.request_deconstruct_transfer(p_job uuid, p_worker text, p_session uuid, p_attempt integer, p_secret text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result uuid;
BEGIN
 IF length(p_secret) < 64 OR p_attempt < 1 THEN RAISE EXCEPTION 'invalid request'; END IF;
 PERFORM 1 FROM public.jobs WHERE id = p_job AND job_type = 'deconstruct_track'
   AND run_on = 'runpod' AND status = 'running' AND claimed_by = p_worker
   AND gpu_session_id = p_session AND attempts = p_attempt AND lease_expires_at > now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid deconstruction lease'; END IF;
 INSERT INTO public.deconstruct_transfer_requests(job_id, worker_id, session_id, attempt, secret_hash)
 VALUES (p_job, p_worker, p_session, p_attempt, public.digest(p_secret, 'sha256')) RETURNING id INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.request_deconstruct_transfer(uuid,text,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_deconstruct_transfer(uuid,text,uuid,integer,text) TO wfdj_music;
