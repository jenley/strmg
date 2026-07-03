import crypto from 'node:crypto';

// 通用哈希 (用于 token、非密码场景)
export function hashValue(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// 密码哈希 (scrypt + salt, 防暴力破解)
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

// 密码验证 (兼容旧 SHA-256 哈希)
export function verifyPassword(password, stored) {
  if (!stored) return false;

  // 新格式: salt:hash (scrypt)
  if (stored.includes(':')) {
    const [salt, hash] = stored.split(':');
    if (!salt || !hash) return false;
    const verify = crypto.scryptSync(password, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(verify, 'hex'));
  }

  // 旧格式: 纯 SHA-256 (向后兼容, 首次登录后自动升级)
  const legacyHash = crypto.createHash('sha256').update(password).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(stored, 'hex'),
    Buffer.from(legacyHash, 'hex'),
  );
}

export function generateId(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}
