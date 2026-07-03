import { Router } from 'express';
import { sanitizeText } from '../utils/validators.js';

export function createAuthRouter(deps) {
  const {
    defaultAdminUsername, requireAuth, shouldForcePasswordChange,
    verifyPassword, setAdminPassword, issueSession, clearSession,
  } = deps;
  const router = Router();

  router.get('/setup-required', (_req, res) => {
    res.json({ required: shouldForcePasswordChange() });
  });

  router.post('/setup-password', (req, res) => {
    const newPassword = sanitizeText(req.body?.newPassword);
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: '密码至少需要 8 个字符。' });
    }
    setAdminPassword(newPassword);
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  router.post('/login', (req, res) => {
    const password = sanitizeText(req.body?.password);
    if (!password) return res.status(400).json({ error: '请输入密码。' });
    if (!verifyPassword(password)) return res.status(401).json({ error: '密码错误。' });
    if (shouldForcePasswordChange()) {
      const token = issueSession();
      return res.json({ token, username: defaultAdminUsername, mustChangePassword: true });
    }
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  router.get('/me', requireAuth(), (_req, res) => {
    res.json({ username: defaultAdminUsername, mustChangePassword: shouldForcePasswordChange() });
  });

  router.post('/logout', requireAuth(), (_req, res) => {
    clearSession();
    res.json({ ok: true });
  });

  router.put('/password', requireAuth(), (req, res) => {
    const newPassword = sanitizeText(req.body?.newPassword);
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: '密码至少需要 8 个字符。' });
    }
    setAdminPassword(newPassword);
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  return router;
}
