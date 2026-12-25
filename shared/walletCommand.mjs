const pending = new Map();

export function walletCommand(store, scope, send) {
  if (pending.has(scope)) return pending.get(scope);
  const run = async () => {
    let key = await store.get(scope);
    if (!key) {
      key = store.uuid();
      await store.set(scope, key);
    }
    const result = await send(key);
    if (result.success !== true) throw new Error("Wallet action not confirmed. Check your history.");
    await store.remove(scope);
    if (result.replayed) throw new Error("This action was already recorded. No new transaction was made. Check your history.");
    return result;
  };
  const promise = run().finally(() => pending.delete(scope));
  pending.set(scope, promise);
  return promise;
}
