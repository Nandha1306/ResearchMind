/*
 * Entry point of the single-process deployment: `npm run start:deploy`
 * after `npm run build:deploy`. See launcher.ts and
 * docs/deployment/free-tier-plan.md.
 */
import { installShutdownCoordinator } from "../../../packages/shared/lifecycle/shutdown";
import {
  GATEWAY_SERVICE,
  INTERNAL_SERVICES,
  SHUTDOWN_HARD_TIMEOUT_MS,
  findRepoRoot,
  launch,
  prepareEnvironment,
  serviceEntry,
} from "./launcher";

// Before any service loads: every service registers its shutdown with this
// coordinator, which owns SIGINT/SIGTERM and exits once.
installShutdownCoordinator({ hardTimeoutMs: SHUTDOWN_HARD_TIMEOUT_MS });

const fail = (message: string) => {
  console.error(`[all-in-one] refusing to start: ${message}`);
  process.exit(1);
};

const root = findRepoRoot(__dirname);
const prepared = prepareEnvironment(process.env, root);
if (!prepared.ok) {
  fail(prepared.message);
} else {
  for (const note of prepared.notes) console.log(`[all-in-one] ${note}`);
  launch({
    env: process.env,
    publicPort: prepared.publicPort,
    services: INTERNAL_SERVICES.map((service) => ({ ...service, entry: serviceEntry(root, service.name) })),
    gatewayEntry: serviceEntry(root, GATEWAY_SERVICE),
    load: (entry) => require(entry),
  }).catch((error: Error) => fail(error.message));
}
