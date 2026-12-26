/**
 * The vault as a Durable Object (SQLite storage): "owner" (the Wilma login and
 * everything the server keeps) and "keyring" (the generated encryption key).
 * Both share one class: another class would need a new migration in every
 * deployed copy's config.
 */
import { DurableObject } from "cloudflare:workers";
import { randomKeyHex } from "./crypto.js";
import { encryptionKey, ownerPin, type Env } from "./env.js";
import { Vault, type SignInStep, type SignInTransaction, type WilmaLogin } from "./vault.js";

export class WilmaVault extends DurableObject<Env> {
  private vault: Vault;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.vault = new Vault(ctx.storage, {
      pin: ownerPin(env),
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

  checkPin(input: string, client: string) {
    return this.vault.checkPin(input, client);
  }
  rateLimit(bucket: string, limit: number, windowMs: number) {
    return this.vault.rateLimit(bucket, limit, windowMs);
  }
  claimLeave(who: string, login: number, lookedAfter?: string) {
    return this.vault.claimLeave(who, login, lookedAfter);
  }
  settleLeave(who: string, id: string, sent: boolean) {
    return this.vault.settleLeave(who, id, sent);
  }
  reserveWilmaLogin(signIn: string, linkNonce?: string) {
    return this.vault.reserveWilmaLogin(signIn, linkNonce);
  }
  loadLogin() {
    return this.vault.loadLogin();
  }
  loginWithVersion() {
    return this.vault.loginWithVersion();
  }
  claimToolLogin(version: number) {
    return this.vault.claimToolLogin(version);
  }
  claimCode(version: number) {
    return this.vault.claimCode(version);
  }
  loginUnreadable() {
    return this.vault.loginUnreadable();
  }
  pauseToolLogins(version: number, ms: number) {
    return this.vault.pauseToolLogins(version, ms);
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
  saveLoginFor(signIn: string, login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean, linkNonce?: string) {
    return this.vault.saveLoginFor(signIn, login, session, twoStep, linkNonce);
  }
  clearLogin() {
    return this.vault.clearLogin();
  }
  forgetLogin() {
    return this.vault.forgetLogin();
  }
  settingsEpoch() {
    return this.vault.settingsEpoch();
  }
  bumpSettingsEpoch() {
    return this.vault.bumpSettingsEpoch();
  }
  markGrantRevoked(grantId: string) {
    return this.vault.markGrantRevoked(grantId);
  }
  grantRevoked(grantId: string) {
    return this.vault.grantRevoked(grantId);
  }
  loginVersion() {
    return this.vault.loginVersion();
  }
  loadSession(account: string) {
    return this.vault.loadSession(account);
  }
  saveSession(account: string, state: string) {
    return this.vault.saveSession(account, state);
  }
  removeSession(account: string) {
    return this.vault.removeSession(account);
  }
  putSignIn(id: string, tx: SignInTransaction) {
    return this.vault.putSignIn(id, tx);
  }
  updateSignIn(id: string, tx: SignInTransaction, loaded: SignInStep) {
    return this.vault.updateSignIn(id, tx, loaded);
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
}
