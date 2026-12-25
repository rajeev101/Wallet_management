import { walletCommand } from "./walletCommand.mjs";

const store = {
  get: scope => sessionStorage.getItem(scope),
  set: (scope, key) => sessionStorage.setItem(scope, key),
  remove: scope => sessionStorage.removeItem(scope),
  uuid: () => crypto.randomUUID(),
};

export function browserWalletCommand(path, payload, send) {
  const user = JSON.parse(sessionStorage.getItem("cpacUser") || "null");
  const actor = user?._id || user?.id;
  if (!actor) throw new Error("Please sign in again.");
  const scope = JSON.stringify([actor, path, payload.vendorId, payload.studentId, payload.customerId, payload.amount, payload.description]);
  return walletCommand(store, scope, idempotencyKey => send({ ...payload, idempotencyKey }));
}
