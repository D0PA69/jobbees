import { createHash, randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function deriveKey(password: string, saltHex: string, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    nodeScrypt(
      password,
      Buffer.from(saltHex, 'hex'),
      KEY_LEN,
      { N, r, p, maxmem: 32 * 1024 * 1024 },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      }
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Password must be between 8 and 128 characters.');
  }
  const saltHex = randomBytes(16).toString('hex');
  const derived = await deriveKey(password, saltHex, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof password !== 'string' || !storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];

  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !saltHex || !expectedHex) {
    return false;
  }

  try {
    const derived = await deriveKey(password, saltHex, N, r, p);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expectedBuf.length) return false;
    return timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

// Constant-time dummy verification target so unknown-email login attempts perform comparable scrypt work
export const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$0123456789abcdef0123456789abcdef$' + '0'.repeat(128);

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = createHash('sha256').update(a, 'utf8').digest();
  const bufB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(bufA, bufB) && a.length === b.length;
}
