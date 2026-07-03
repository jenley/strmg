import cron from 'node-cron';

export function createMaintenanceService({ cleanupExpiredRuns, getConfiguredTimezone }) {
  let maintenanceJob = null;

  function startMaintenanceJobs() {
    cleanupExpiredRuns();
    if (maintenanceJob) maintenanceJob.stop();
    maintenanceJob = cron.schedule('0 15 3 * * *', () => {
      try { cleanupExpiredRuns(); } catch (err) { console.error('Cleanup failed:', err); }
    }, { timezone: getConfiguredTimezone() });
  }

  return { startMaintenanceJobs };
}
