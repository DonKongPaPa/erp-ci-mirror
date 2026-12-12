/** The error node a control points at when it has a validation message. */
export function fieldErrorId(controlId: string): string {
  return `${controlId}-error`;
}
