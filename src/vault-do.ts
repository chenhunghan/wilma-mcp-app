/**
 * The vault as a Durable Object (SQLite storage): "owner" (the Wilma login and
 * everything the server keeps) and "keyring" (the generated encryption key).
 * Both share one class: another class would need a new migration in every
 * deployed copy's config.
 */
import { DurableObject } from "cloudflare:workers";
import { randomKeyHex } from "./crypto.js";
import { encryptionKey, type Env } from "./env.js";
import { Vault, type SignInTransaction, type WilmaLogin } from "./vault.js";

export class WilmaVault extends DurableObject<Env> {
  private vault: Vault;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.vault = new Vault(ctx.storage, {
      passphrase: env.OWNER_PASSPHRASE,
      encryptionKey: () => encryptionKey(env),
    });
  }

  /** Only called on the "keyring" instance. */
  async generatedKey(): Promise<string> {
    // Storage calls hold other events back (input gate): two first requests get one key
    let key = await this.ctx.storage.get<string>("generated-key");
    if (!key) {
      key = randomKeyHex();
      await this.ctx.storage.put("generated-key", key);
    }
    return key;
  }

  checkPassphrase(input: string, client: string) {
    return this.vault.checkPassphrase(input, client);
  }
  rateLimit(bucket: string, limit: number, windowMs: number) {
    return this.vault.rateLimit(bucket, limit, windowMs);
  }
  reserveWilmaLogin(signIn: string, linkNonce?: string) {
    return this.vault.reserveWilmaLogin(signIn, linkNonce);
  }
  loadLogin() {
    return this.vault.loadLogin();
  }
  loginUnreadable() {
    return this.vault.loginUnreadable();
  }
  markLoginRejected(version: number) {
    return this.vault.markLoginRejected(version);
  }
  loginRejected(version: number) {
    return this.vault.loginRejected(version);
  }
  loginInfo() {
    return this.vault.loginInfo();
  }
  saveLogin(login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean) {
    return this.vault.saveLogin(login, session, twoStep);
  }
  clearLogin() {
    return this.vault.clearLogin();
  }
  loginVersion() {
    return this.vault.loginVersion();
  }
  loadSession() {
    return this.vault.loadSession();
  }
  saveSession(state: string) {
    return this.vault.saveSession(state);
  }
  removeSession() {
    return this.vault.removeSession();
  }
  putSignIn(id: string, tx: SignInTransaction) {
    return this.vault.putSignIn(id, tx);
  }
  getSignIn(id: string) {
    return this.vault.getSignIn(id);
  }
  deleteSignIn(id: string) {
    return this.vault.deleteSignIn(id);
  }
  issueLinkNonce() {
    return this.vault.issueLinkNonce();
  }
  peekLinkNonce(nonce: string) {
    return this.vault.peekLinkNonce(nonce);
  }
  consumeLinkNonce(nonce: string) {
    return this.vault.consumeLinkNonce(nonce);
  }
}
