-- Serialize starts for the same account so simultaneous requests cannot both win.
CREATE FUNCTION public.enforce_playback_stream_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  stream_limit integer;
  ended_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('start_playback:' || NEW.user_id::text));
  SELECT GREATEST(1, max_concurrent_streams) INTO stream_limit
    FROM site_settings WHERE id = true;
  UPDATE video_sessions
    SET is_active = false, ended_at = now(), end_reason = 'ended_by_new_stream'
    WHERE id IN (
      SELECT id FROM video_sessions
      WHERE user_id = NEW.user_id AND is_active
        AND last_heartbeat_at >= now() - interval '10 minutes'
      ORDER BY started_at DESC, id DESC OFFSET (COALESCE(stream_limit, 1) - 1)
    );
  GET DIAGNOSTICS ended_count = ROW_COUNT;
  IF ended_count > 0 AND NOT EXISTS (
    SELECT 1 FROM piracy_flags WHERE user_id = NEW.user_id AND type = 'concurrent_streams'
      AND created_at >= now() - interval '15 minutes'
  ) THEN
    INSERT INTO piracy_flags (user_id, video_id, type, severity, reason, evidence, status)
      VALUES (NEW.user_id, NEW.video_id, 'concurrent_streams', 'low',
        'Replaced an earlier playback session',
        jsonb_build_object('ended_sessions_count', ended_count, 'max_concurrent_streams', stream_limit), 'open');
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_playback_stream_limit() FROM PUBLIC;
CREATE TRIGGER enforce_playback_stream_limit BEFORE INSERT ON public.video_sessions
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION public.enforce_playback_stream_limit();

-- Share registration's per-account lock when counting weekly removals.
CREATE OR REPLACE FUNCTION remove_my_device(p_device_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_removals_used INT := 0;
  v_device RECORD;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('register_device:' || v_user_id::text));
  SELECT * INTO v_device
  FROM user_devices
  WHERE id = p_device_id
    AND user_id = v_user_id
    AND revoked_at IS NULL;

  IF v_device.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Active device not found.');
  END IF;

  SELECT COUNT(*) INTO v_removals_used
  FROM audit_log
  WHERE actor_id = v_user_id
    AND action = 'device.self_remove'
    AND created_at >= NOW() - INTERVAL '7 days';

  IF v_removals_used >= 2 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'removal_limit_reached',
      'message', 'You can only remove 2 devices every 7 days. Please contact support for help.'
    );
  END IF;

  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE id = p_device_id AND user_id = v_user_id;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_user_id
    AND device_id = p_device_id::text
    AND is_active = true;

  PERFORM write_audit(
    actor => v_user_id,
    action => 'device.self_remove',
    entity => 'user_devices',
    entity_id => p_device_id::text,
    entity_name => v_device.label,
    diff => jsonb_build_object('device_id', p_device_id, 'label', v_device.label)
  );

  RETURN jsonb_build_object('ok', true, 'device_id', p_device_id);
END;
$$;
