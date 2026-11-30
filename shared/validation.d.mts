export const AMOUNT_ERROR: string;
export const SAMAGRA_ERROR: string;
export function validationError(validator: (value: unknown) => unknown, value: unknown): string;
export function isSamagraInput(value: unknown): boolean;
export function isWholeAmountInput(value: unknown): boolean;
export function validateStudentId(value: unknown): string;
export function validateSamagraId(value: unknown): string;
export function parseWholeAmount(value: unknown): number;