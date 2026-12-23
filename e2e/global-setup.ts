import { buildLocal } from "./support/local.js";
import { bundleWorker } from "./support/worker.js";

/** Bundles the Worker and the local command once for every test; each test runs its own copy of them. */
export default function globalSetup(): void {
  bundleWorker();
  buildLocal();
}
