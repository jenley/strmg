import { Router } from 'express';

export function createConfigRouter(deps) {
  const { requireAuth, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig } = deps;
  const router = Router();

  router.get('/', requireAuth(), (_req, res) => {
    res.json(getAppConfigPayload());
  });

  router.put('/', requireAuth(), (req, res) => {
    const { errors, config } = normalizeAppConfigPayload(req.body);
    if (errors.length) return res.status(400).json({ errors });
    applyAppConfig(config);
    res.json(getAppConfigPayload());
  });

  return router;
}
