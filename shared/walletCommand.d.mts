interface CommandStore {
  get(scope: string): Promise<string | null>;
  set(scope: string, key: string): Promise<void>;
  remove(scope: string): Promise<void>;
  uuid(): string;
}
export function walletCommand<T extends { success: boolean; replayed?: boolean }>(
  store: CommandStore, scope: string, send: (key: string) => Promise<T>
): Promise<T>;
