export interface UploadTokenPayload {
  video_id: string;
  user_id: string;
  allowed_size: number;
  expires_at: number; // Unix timestamp in seconds
}

export interface PreviewTokenPayload {
  video_id: string;
  user_id: string;
  role: 'admin' | 'staff';
  expires_at: number; // Unix timestamp in seconds
}

export interface StudentPlaybackTokenPayload {
  role: 'student';
  user_id: string;
  video_id: string;
  lesson_id: string;
  device_id: string;
  session_id: string;
  token_session_id: string;
  expires_at: number; // Unix timestamp in seconds
}

export interface VideoRendition {
  name: '360p' | '480p' | '720p' | '1080p';
  width: number;
  height: number;
  video_bitrate: string;
  audio_bitrate: string;
  bandwidth: number;
  playlist: string;
}

export interface VideoTranscodeJob {
  videoId: string;
  originalPath: string;
  filename: string;
}

export interface VideoProbeResult {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  codec: string;
}

