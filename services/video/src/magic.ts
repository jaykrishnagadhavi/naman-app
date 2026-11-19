import fs from 'fs';

export interface MagicCheckResult {
  valid: boolean;
  format?: 'mp4' | 'mov' | 'mkv' | 'webm';
  error?: string;
}

/**
 * Validates raw buffer magic bytes for allowed video containers: MP4, MOV, MKV, WebM.
 */
export function validateVideoBuffer(buffer: Buffer): MagicCheckResult {
  if (buffer.length < 12) {
    return { valid: false, error: 'File header too small to determine format' };
  }

  // 1. Check MKV / WebM EBML ID: 0x1A 0x45 0xDF 0xA3
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    // Check doctype within first 64 bytes
    const headerStr = buffer.subarray(0, Math.min(buffer.length, 64)).toString('latin1');
    if (headerStr.includes('webm')) {
      return { valid: true, format: 'webm' };
    }
    return { valid: true, format: 'mkv' };
  }

  // 2. Check ISO Base Media File Format (MP4 / QuickTime MOV):
  // Bytes 4..8 must be 'ftyp'
  const ftypTag = buffer.subarray(4, 8).toString('ascii');
  if (ftypTag === 'ftyp') {
    const majorBrand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (majorBrand.startsWith('qt')) {
      return { valid: true, format: 'mov' };
    }
    return { valid: true, format: 'mp4' };
  }

  // 3. QuickTime classic (moov or mdat or wide at start)
  const firstTag = buffer.subarray(4, 8).toString('ascii');
  if (['moov', 'mdat', 'wide', 'free'].includes(firstTag)) {
    return { valid: true, format: 'mov' };
  }

  return {
    valid: false,
    error: 'Unsupported or invalid video format. Allowed formats: MP4, MOV, MKV, WebM',
  };
}

/**
 * Reads the first 256 bytes of a file on disk and checks magic bytes.
 */
export async function checkFileMagic(filePath: string): Promise<MagicCheckResult> {
  return new Promise((resolve) => {
    try {
      const fd = fs.openSync(filePath, 'r');
      const buffer = Buffer.alloc(256);
      const bytesRead = fs.readSync(fd, buffer, 0, 256, 0);
      fs.closeSync(fd);

      if (bytesRead < 12) {
        return resolve({ valid: false, error: 'File too small' });
      }

      const result = validateVideoBuffer(buffer.subarray(0, bytesRead));
      resolve(result);
    } catch (err: any) {
      resolve({ valid: false, error: err.message || 'Error reading file header' });
    }
  });
}

