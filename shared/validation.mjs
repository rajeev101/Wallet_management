export const AMOUNT_ERROR = 'Enter a positive whole-number amount (no decimals, signs, spaces, or symbols).';
export const SAMAGRA_ERROR = 'Samagra ID must be exactly 8 digits (0-9).';
export const PASSWORD_ERROR = 'Password must be between 8 and 16 characters.';

export function validationError(validator, value) {
  try { validator(value); return ''; } catch (error) { return error.message; }
}

export const isSamagraInput = value => typeof value === 'string' && /^[0-9]{0,8}$/.test(value);
export const isWholeAmountInput = value => typeof value === 'string' && /^\d*$/.test(value);

export function validateStudentId(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Student ID is required.');
  return value.trim();
}

export function validateSamagraId(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Samagra ID is required.');
  const identity = value.trim();
  if (!/^[0-9]{8}$/.test(identity)) throw new Error(SAMAGRA_ERROR);
  return identity;
}

export function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 16) throw new Error(PASSWORD_ERROR);
  return value;
}

export function parseWholeAmount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) throw new Error(AMOUNT_ERROR);
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error(AMOUNT_ERROR);
  return amount;
}