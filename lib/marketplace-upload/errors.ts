import util from 'node:util';

export function describeUnknownError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || util.inspect(error, { depth: 6, breakLength: 120 });
  }
  return util.inspect(error, { depth: 6, breakLength: 120 });
}
