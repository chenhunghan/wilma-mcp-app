/* The SessionStore interface from wilma-cli's session-store.ts (the file-backed store itself stays in the CLI). */
export interface SessionStore {
  load(key: string, legacyKey?: string): Promise<string | null>;
  save(key: string, state: string, legacyKey?: string): Promise<void>;
  remove(key: string, legacyKey?: string): Promise<void>;
}
