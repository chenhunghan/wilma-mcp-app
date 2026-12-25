/** The tool call under way, for what happens deep inside it, also in the copied tools and the client library. */
import { AsyncLocalStorage } from "node:async_hooks";

const call = new AsyncLocalStorage<AbortSignal>();

export const duringCall = <T>(signal: AbortSignal, run: () => T): T => call.run(signal, run);

/** Aborts when the assistant gives the call up. It's the same one all through a call. */
export const callSignal = (): AbortSignal | undefined => call.getStore();

/** `taken`: Wilma answered the form itself with something else than "you're logged out". `redirected`: and that leads to another page. */
export type FormSent = { taken?: boolean; redirected?: boolean };
const form = new AsyncLocalStorage<FormSent>();

export const duringSend = <T>(sent: FormSent, run: () => T): T => form.run(sent, run);
export const formSent = (): FormSent | undefined => form.getStore();

/** The assistant gave the call up before its form was sent. */
export class GivenUpError extends Error {
  constructor() {
    super("The call was given up. Nothing was sent to Wilma.");
    this.name = "GivenUpError";
  }
}
