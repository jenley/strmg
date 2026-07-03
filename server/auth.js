import crypto from 'node:crypto';
import { hashValue, hashPassword, verifyPassword } from './utils/id.js';

export function createAuthContext({ getSetting, setSetting }) {
  function shouldForcePasswordChange() {
    return getSetting('force_password_change') === '1';
  }

  function verifyAdminPassword(password) {
    const stored = getSetting('admin_password_hash');
    return verifyPassword(password, stored);
  }

  function setAdminPassword(password) {
    setSetting('admin_password_hash', hashPassword(password));
    setSetting('force_password_change', '0');
  }

  function issueSession() {
    const token = crypto.randomBytes(24).toString('hex');
    setSetting('session_token_hash', hashValue(token));
    return token;
  }

  function clearSession() {
    setSetting('session_token_hash', '');
  }

  function requireAuth(options = {}) {
    return (req, res, next) => {
      const authHeader = req.headers.authorization;
      const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (!token) {
        return res.status(401).json({ code: 'UNAUTHORIZED', error: '请先登录。' });
      }

      const tokenHash = getSetting('session_token_hash');
      if (!tokenHash) {
        return res.status(401).json({ code: 'UNAUTHORIZED', error: '登录状态已失效。' });
      }

      // timing-safe 比较
      const providedHash = hashValue(token);
      if (tokenHash.length !== providedHash.length ||
          !crypto.timingSafeEqual(Buffer.from(tokenHash, 'hex'), Buffer.from(providedHash, 'hex'))) {
        return res.status(401).json({ code: 'UNAUTHORIZED', error: '登录状态已失效。' });
      }

      if (shouldForcePasswordChange() && !options.allowWhenPasswordChangeRequired) {
        return res.status(403).json({ code: 'PASSWORD_CHANGE_REQUIRED', error: '请先设置管理员密码。' });
      }

      next();
    };
  }

  return { shouldForcePasswordChange, verifyPassword: verifyAdminPassword, setAdminPassword, issueSession, clearSession, requireAuth };
}
