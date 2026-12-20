import { bundleWorker } from "./support/worker.js";

/** Bundles the Worker once for every test; each test runs its own copy of it. */
export default function globalSetup(): void {
  bundleWorker();
}
