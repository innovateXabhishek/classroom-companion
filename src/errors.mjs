export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(condition, status, message) {
  if (!condition) throw new Problem(status, message);
}
export function textValue(value, max, label) {
  check(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, 400,
    `Enter ${label} (up to ${max} characters).`);
  return value.trim();
}
