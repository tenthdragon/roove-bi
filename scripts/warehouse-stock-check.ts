import { loadEnvConfig } from '@next/env';
import { runStockChecks } from '../lib/warehouse-stock-monitor';

loadEnvConfig(process.cwd());
runStockChecks().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Warehouse check failed');
  process.exitCode = 1;
});
