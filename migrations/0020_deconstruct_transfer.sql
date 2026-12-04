-- Ephemeral deconstruction signing rendezvous. Only the control plane can read
-- the table; the pod can create a request and retrieve its response with a nonce.
CREATE TABLE public.deconstruct_transfer_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid NOT NULL REFERENCES public.jobs(id),
 worker_id text NOT NULL, session_id uuid NOT NULL, attempt integer NOT NULL,
 secret_hash bytea NOT NULL, response jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.deconstruct_transfer_requests FROM PUBLIC, wfdj_music, wfdj_readonly;
GRANT SELECT, UPDATE, DELETE ON public.deconstruct_transfer_requests TO wfdj_app;

CREATE FUNCTION public.request_deconstruct_transfer(p_job uuid, p_worker text, p_session uuid, p_secret text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result uuid; current_attempt integer;
BEGIN
 IF length(p_secret) < 64 THEN RAISE EXCEPTION 'invalid request secret'; END IF;
 SELECT attempts INTO current_attempt FROM public.jobs WHERE id = p_job AND job_type = 'deconstruct_track'
   AND run_on = 'runpod' AND status = 'running' AND claimed_by = p_worker
   AND gpu_session_id = p_session AND lease_expires_at > now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid deconstruction lease'; END IF;
 INSERT INTO public.deconstruct_transfer_requests(job_id, worker_id, session_id, attempt, secret_hash)
 VALUES (p_job, p_worker, p_session, current_attempt, public.digest(p_secret, 'sha256')) RETURNING id INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.read_deconstruct_transfer(p_id uuid, p_secret text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT r.response FROM public.deconstruct_transfer_requests r JOIN public.jobs j ON j.id = r.job_id
 WHERE r.id = p_id AND r.secret_hash = public.digest(p_secret, 'sha256')
 AND r.created_at > now() - interval '20 minutes' AND j.status = 'running'
 AND j.claimed_by = r.worker_id AND j.gpu_session_id = r.session_id
 AND j.attempts = r.attempt AND j.lease_expires_at > now()
$$;
REVOKE ALL ON FUNCTION public.request_deconstruct_transfer(uuid,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_deconstruct_transfer(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_deconstruct_transfer(uuid,text,uuid,text) TO wfdj_music;
GRANT EXECUTE ON FUNCTION public.read_deconstruct_transfer(uuid,text) TO wfdj_music;
